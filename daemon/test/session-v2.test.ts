import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/session-manager.js';
import { validateClientFrame } from '../src/protocol.js';
import type { Terminal } from '../src/pty.js';

class Fake implements Terminal {
  pid = 42; writes: string[] = []; killed = 0;
  sizes: [number, number][] = [];
  data: (data: string) => void = () => {}; exit: (event: { exitCode: number }) => void = () => {};
  write(data: string) { this.writes.push(data); }
  resize(cols: number, rows: number) { this.sizes.push([cols, rows]); } kill() { this.killed++; }
  onData(cb: (data: string) => void) { this.data = cb; }
  onExit(cb: (event: { exitCode: number }) => void) { this.exit = cb; }
}
test('v2 frames require exact keys and validated values', () => {
  const sid = 'a'.repeat(32);
  for (const frame of [{t:'hello'}, {t:'auth',token:'x'}, {t:'attach',sid,lastSeq:0},
    {t:'create',name:'hi'}, {t:'resize',sid,cols:1,rows:500}]) assert(validateClientFrame(frame));
  for (const frame of [{t:'hello',x:1}, {t:'attach',sid,lastSeq:-1}, {t:'attach',sid,lastSeq:2**53},
    {t:'create',name:' '}, {t:'create',name:'\n'}, {t:'input',sid},
    {t:'resize',sid,cols:0,rows:1}, {t:'resize',sid,cols:501,rows:24},
    {t:'create',name:'x'.repeat(41)}, {t:'create',name:'bad',extra:1}, {t:'close',sid:'bad'}]) assert(!validateClientFrame(frame));
});
test('rings isolate output and revoke wipes without killing children', () => {
  const terms: Fake[] = [];
  const manager = new SessionManager({spawn: () => { const t = new Fake(); terms.push(t); return t; }});
  const a = manager.create('A')!, b = manager.create('B')!;
  terms[0].data('canary A'); terms[1].data('canary B'); terms[0].data('second');
  const replay: string[] = [];
  manager.replay(a.id, 1, (_, data) => replay.push(data.toString()));
  assert.deepEqual(replay, ['second']);
  manager.wipeAll();
  manager.replay(b.id, undefined, (_, data) => replay.push(data.toString()));
  assert.deepEqual(replay, ['second']); assert.equal(terms[0].killed, 0); assert.equal(terms[1].killed, 0);
});
test('slot reservation handles reentrant creates and failures', () => {
  let manager: SessionManager; let calls = 0;
  manager = new SessionManager({spawn: () => { calls++; if (calls < 12) manager.create(); return new Fake(); }});
  manager.create(); assert.equal(manager.list().length, 8); assert.equal(calls, 8);
  const broken = new SessionManager({spawn: () => { throw new Error('spawn'); }});
  assert.throws(() => broken.create()); assert.equal(broken.list().length, 0);
});
test('changed process start time prevents both signals', () => {
  let start = 'original'; const signals: string[] = []; let later = () => {};
  const manager = new SessionManager({spawn: () => new Fake(), startTime: () => start,
    signal: (_pid, sig) => { signals.push(sig); }, delay: fn => { later = fn; }});
  const s = manager.create()!; start = 'reused'; manager.close(s.id); later();
  assert.deepEqual(signals, []);
});
test('exit wipes only its own ring', () => {
  const terms: Fake[] = [];
  const manager = new SessionManager({spawn: () => { const t = new Fake(); terms.push(t); return t; }});
  const a = manager.create()!, b = manager.create()!;
  terms[0].data('A'); terms[1].data('B'); terms[0].exit({exitCode: 0});
  const out: string[] = []; manager.replay(a.id, undefined, (_, d) => out.push(d.toString()));
  manager.replay(b.id, undefined, (_, d) => out.push(d.toString())); assert.deepEqual(out, ['B']);
});

test('socket hello gate, subscription isolation, rate budget and revoke', async () => {
  const { LatchServer } = await import('../src/server.js');
  const { Store } = await import('../src/store.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { WebSocket } = await import('ws');
  const { once: nodeOnce } = await import('node:events');
  const once = (ws: InstanceType<typeof WebSocket>, event: string) => nodeOnce(ws, event, {signal: AbortSignal.timeout(3000)});
  const waitForFrame = async (ws: InstanceType<typeof WebSocket>, predicate: (frame: any) => boolean, ms = 3000) => {
    const deadline = Date.now() + ms;
    while (true) {
      const [data] = await nodeOnce(ws, 'message', { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) });
      const frame = JSON.parse(data.toString());
      if (predicate(frame)) return frame;
    }
  };
  const dir = mkdtempSync(join(tmpdir(), 'latch-v2-'));
  const store = new Store(dir), { token } = store.add();
  const term = new Fake(); const notices: string[] = [];
  const server = new LatchServer({origin:'http://localhost:8787',port:0,store,terminal:term,
    notify: event => { notices.push(event); return true; }});
  const sockets: InstanceType<typeof WebSocket>[] = [];
  try {
    const addr = await server.listen(); assert(addr && typeof addr !== 'string');
    const open = async () => { const ws = new WebSocket(`ws://127.0.0.1:${addr.port}`, {origin:'http://localhost:8787'});
      sockets.push(ws); await once(ws, 'open'); return ws; };
    const next = (ws: InstanceType<typeof WebSocket>) => waitForFrame(ws, () => true);
    const bad = await open(); bad.send(JSON.stringify({t:'hello'})); await once(bad,'close');
    assert.deepEqual(notices, []);
    const ws = await open(); ws.send(JSON.stringify({t:'auth',token}));
    ws.send(JSON.stringify({t:'hello'})); assert.deepEqual(await next(ws), {t:'ready'});
    ws.send(JSON.stringify({t:'create'})); const listing = await next(ws); const sid = listing.sessions[0].id;
    ws.send(JSON.stringify({t:'input',sid,data:Buffer.from('secret').toString('base64')}));
    assert.deepEqual(await next(ws), {t:'error',code:'no_session',msg:'No session'});
    assert.deepEqual(term.writes, []);
    ws.send(JSON.stringify({t:'attach',sid}));
    ws.send(JSON.stringify({t:'list'})); await next(ws);
    term.data('canary'); const output = await next(ws); assert.equal(output.sid,sid);
    ws.send(JSON.stringify({t:'rename',sid,name:'changed'})); await next(ws);
    ws.send(JSON.stringify({t:'rename',sid,name:'fourth'})); await next(ws);
    ws.send(JSON.stringify({t:'rename',sid,name:'fifth'})); await next(ws);
    ws.send(JSON.stringify({t:'rename',sid,name:'sixth'})); assert.equal((await next(ws)).code,'rate_limit');
    const closed = once(ws,'close'); server.revoke('--all'); await closed;
    assert.equal(term.killed, 0);
  } finally { sockets.forEach(ws => ws.terminate()); await server.close(); rmSync(dir,{recursive:true,force:true}); }
});

test('injected sockets enforce gates and per-session fanout', async () => {
  const { EventEmitter } = await import('node:events');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { LatchServer } = await import('../src/server.js');
  const { Store } = await import('../src/store.js');
  class Socket extends EventEmitter {
    readyState = 1; bufferedAmount = 0; frames: any[] = []; closed = false;
    send(value: string) { this.frames.push(JSON.parse(value)); }
    close() { this.closed = true; this.readyState = 3; this.emit('close'); }
    terminate() { this.close(); } ping() {}
    frame(value: object) { this.emit('message', Buffer.from(JSON.stringify(value)), false); }
  }
  const dir = mkdtempSync(join(tmpdir(),'latch-v2-fake-')); const store = new Store(dir);
  const { token } = store.add(); const notices: string[] = []; const term = new Fake();
  const server = new LatchServer({origin:'http://localhost:8787',port:0,store,terminal:term,
    notify: event => { notices.push(event); return true; }});
  const connect = () => { const ws = new Socket(); (server as any).connect(ws, {socket:{remoteAddress:'127.0.0.1'},headers:{}}); return ws; };
  try {
    for (const frame of [{t:'hello'},{t:'list'},{t:'create'}, {t:'attach',sid:'a'.repeat(32)}, {t:'input',sid:'a'.repeat(32),data:''}]) {
      const ws = connect(); ws.frame(frame); await new Promise(resolve => setImmediate(resolve)); assert(ws.closed);
    }
    assert.deepEqual(notices, []);
    const a = connect(); a.frame({t:'auth',token}); a.frame({t:'hello'}); a.frame({t:'create'});
    await new Promise(resolve => setImmediate(resolve));
    const sid = a.frames.find(f => f.t === 'sessions').sessions[0].id;
    const invalid = connect(); invalid.frame({t:'auth',token:'unknown'});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(invalid.frames.at(-1).code, 'revoked'); assert(invalid.closed);
    a.frame({t:'input',sid,data:'eA=='}); assert.deepEqual(term.writes, []);
    const b = connect(); b.frame({t:'auth',token}); b.frame({t:'hello'});
    (server as any).budgets.set(store.list()[0].id, Array(4).fill(Number(process.hrtime.bigint() / 1_000_000n)));
    a.frame({t:'attach',sid}); await new Promise(resolve => setImmediate(resolve)); term.data('private');
    for (let i = 0; i < 40; i++) a.frame({t:'input',sid,data:'eA=='});
    await new Promise(resolve => setImmediate(resolve)); assert.equal(a.closed, false);
    a.frame({t:'input',sid,data:Buffer.alloc(32769).toString('base64')});
    await new Promise(resolve => setImmediate(resolve)); assert.equal(a.frames.at(-1).code, 'input_too_large'); assert.equal(a.closed, false);
    assert(a.frames.some(f => f.t === 'output' && f.sid === sid));
    assert(!b.frames.some(f => f.t === 'output'));
    assert.deepEqual(notices, ['attach', 'create', 'session-attach', 'attach']);
    (server as any).budgets.clear();
    b.frame({t:'attach',sid}); await new Promise(resolve => setImmediate(resolve));
    const c = connect(); c.frame({t:'auth',token}); c.frame({t:'hello'}); c.frame({t:'attach',sid});
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(notices, ['attach', 'create', 'session-attach', 'attach', 'attach']);
    (server as any).budgets.set(store.list()[0].id, Array(5).fill(Number(process.hrtime.bigint() / 1_000_000n)));
    const reconnect = connect(); reconnect.frame({t:'auth',token}); reconnect.frame({t:'hello'});
    await new Promise(resolve => setImmediate(resolve)); assert(reconnect.frames.some(f => f.t === 'ready'));
    a.frame({t:'rename',sid,name:'rate'}); await new Promise(resolve => setImmediate(resolve)); assert.equal(a.frames.at(-1).code,'rate_limit');
    server.revoke('--all'); assert(a.closed && b.closed); assert.equal(term.killed,0);
  } finally { await server.close(); rmSync(dir,{recursive:true,force:true}); }
});

test('tmux import verifies before releasing output and closes only its client', async () => {
  const { Tmux } = await import('../src/tmux.js');
  const calls: string[][] = []; const specs: import('../src/pty.js').SpawnSpec[] = [];
  const signals: [number, string][] = []; const terms: Fake[] = [];
  let target = 'other';
  const tmux = new Tmux({ binary: '/bin/tmux', env: { HOME: '/home', TMUX: 'bad', TMUX_TMPDIR: 'bad' },
    execFile: (_file, args, _opts, cb) => {
      calls.push(args); queueMicrotask(() => cb(null, args[0] === 'list-clients' ? `42\t${target}\n` : ''));
      return {} as import('node:child_process').ChildProcess;
    } });
  const manager = new SessionManager({ spawn: spec => { specs.push(spec); const t = new Fake(); terms.push(t); return t; },
    startTime: () => 'start', signal: (pid, signal) => { signals.push([pid, signal]); }, delay: () => {} });
  assert.equal(await manager.importTmux(tmux, 'ok', 'label'), 'failed');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(manager.list(), []); assert.deepEqual(signals, [[42, 'SIGKILL']]);
  target = 'ok';
  assert.equal(await manager.importTmux(tmux, 'ok', 'label'), 'ok');
  assert.deepEqual(terms.at(-1)?.sizes, [[80, 23], [80, 24]]);
  assert.equal(await manager.importTmux(tmux, 'ok', 'label'), 'duplicate');
  assert.deepEqual(specs[0], { file: '/bin/tmux', args: ['attach-session', '-E', '-f', 'ignore-size', '-t', '=ok'],
    env: { HOME: '/home' }, cwd: '/home' });
  assert.deepEqual(calls[0], ['has-session', '-t', '=ok']);
  assert.deepEqual(calls[1], ['list-clients', '-F', '#{client_pid}\t#{session_name}']);
  manager.close(manager.list()[0].id);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(signals, [[42, 'SIGKILL'], [42, 'SIGHUP']]);
  manager.shutdown();
});

test('pending import reserves a slot alongside native creates', async () => {
  const { Tmux } = await import('../src/tmux.js');
  let complete: ((error: Error | null, stdout: string) => void) | undefined;
  const tmux = new Tmux({ binary: '/bin/tmux', execFile: (_file, _args, _opts, cb) => {
    complete = cb; return {} as import('node:child_process').ChildProcess;
  } });
  const manager = new SessionManager({ spawn: () => new Fake(), startTime: () => 'start',
    signal: () => {}, delay: () => {} });
  for (let i = 0; i < 7; i++) assert(manager.create());
  const pending = manager.importTmux(tmux, 'ok', 'ok');
  assert.equal(manager.create(), undefined);
  await new Promise(resolve => setImmediate(resolve)); complete!(new Error('absent'), '');
  assert.equal(await pending, 'failed'); assert(manager.create());
  manager.shutdown();
});

test('import notification fails closed and missing tmux returns fixed frames', async () => {
  const { EventEmitter } = await import('node:events');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { LatchServer } = await import('../src/server.js');
  const { Store } = await import('../src/store.js');
  class Socket extends EventEmitter {
    readyState = 1; bufferedAmount = 0; frames: any[] = [];
    send(value: string) { this.frames.push(JSON.parse(value)); }
    close() { this.readyState = 3; this.emit('close'); } terminate() { this.close(); } ping() {}
    frame(value: object) { this.emit('message', Buffer.from(JSON.stringify(value)), false); }
  }
  const dir = mkdtempSync(join(tmpdir(), 'latch-import-')); const store = new Store(dir);
  const { token } = store.add(); let calls = 0; let allowed = false; const notices: string[] = [];
  const server = new LatchServer({ origin: 'http://localhost:8787', port: 0, store,
    notify: (event, name) => { notices.push(`${event}:${name}`); return event !== 'import' || allowed; },
    tmux: { binary: '/bin/tmux', execFile: (_file, _args, _options, cb) => { calls++; queueMicrotask(() => cb(new Error('secret'), 'secret'));
      return {} as import('node:child_process').ChildProcess; } } });
  const ws = new Socket();
  try {
    (server as any).connect(ws, { socket: { remoteAddress: '127.0.0.1' }, headers: {} });
    ws.frame({ t: 'auth', token }); ws.frame({ t: 'hello' }); ws.frame({ t: 'import', tmux: 'ok' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 0); assert.equal(ws.frames.at(-1).code, 'notification_failed');
    assert(notices.includes('import:ok'));
    ws.frame({ t: 'tmuxList' }); await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(ws.frames.slice(-2), [{ t: 'tmuxSessions', names: [] },
      { t: 'error', code: 'no_tmux', msg: 'tmux unavailable' }]);
    allowed = true;
  } finally { await server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('socket tmux import refuses a switched client without sending output', async () => {
  const { LatchServer } = await import('../src/server.js');
  const { Store } = await import('../src/store.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { WebSocket } = await import('ws');
  const { once } = await import('node:events');
  const dir = mkdtempSync(join(tmpdir(), 'latch-tmux-socket-')); const store = new Store(dir);
  const { token } = store.add(); let terminal: Fake | undefined;
  const server = new LatchServer({ origin: 'http://localhost:8787', port: 0, store,
    notify: () => true, spawnTerminal: () => { terminal = new Fake(); return terminal; },
    tmux: { binary: '/bin/tmux', execFile: (_file, args, _opts, cb) => {
      setImmediate(() => { if (args[0] === 'list-clients') terminal?.data('private');
        cb(null, args[0] === 'list-clients' ? '42\tother\n' : ''); });
      return {} as import('node:child_process').ChildProcess;
    } } });
  let ws: InstanceType<typeof WebSocket> | undefined;
  try {
    const addr = await server.listen(); assert(addr && typeof addr !== 'string');
    ws = new WebSocket(`ws://127.0.0.1:${addr.port}`, { origin: 'http://localhost:8787' });
    await once(ws, 'open'); const frames: any[] = [];
    ws.on('message', data => frames.push(JSON.parse(data.toString())));
    ws.send(JSON.stringify({ t: 'auth', token })); ws.send(JSON.stringify({ t: 'hello' }));
    ws.send(JSON.stringify({ t: 'import', tmux: 'ok' }));
    const deadline = Date.now() + 3000;
    while (!frames.some(f => f.code === 'tmux_failed') && Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 10));
    assert(frames.some(f => f.code === 'tmux_failed'));
    assert(!frames.some(f => f.t === 'output'));
  } finally { ws?.terminate(); await server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('unverified tmux bytes never reach fanout or a later ring', async () => {
  const { Tmux } = await import('../src/tmux.js');
  let verify: ((error: Error | null, stdout: string) => void) | undefined;
  let term: Fake | undefined; const output: string[] = [];
  const tmux = new Tmux({ binary: '/bin/tmux', execFile: (_file, args, _opts, cb) => {
    if (args[0] === 'has-session') queueMicrotask(() => cb(null, ''));
    else verify = cb;
    return {} as import('node:child_process').ChildProcess;
  } });
  const manager = new SessionManager({ spawn: () => { term = new Fake(); return term; },
    startTime: () => 'start', signal: () => {}, delay: () => {},
    output: (_sid, _seq, bytes) => output.push(bytes.toString()) });
  const importing = manager.importTmux(tmux, 'ok', 'ok');
  await new Promise(resolve => setImmediate(resolve));
  term!.data('private'); assert.deepEqual(output, []);
  verify!(null, '42\tother\n'); assert.equal(await importing, 'failed');
  assert.deepEqual(manager.list(), []); assert.deepEqual(output, []);
  manager.shutdown();
});


test('tmux import waits for a client that registers late without releasing earlier output', async () => {
  const { Tmux } = await import('../src/tmux.js');
  let checks = 0; let term: Fake | undefined; const output: string[] = [];
  const tmux = new Tmux({ binary: '/bin/tmux', execFile: (_file, args, _opts, cb) => {
    queueMicrotask(() => {
      if (args[0] !== 'list-clients') { cb(null, ''); return; }
      term!.data('private'); cb(null, ++checks < 3 ? '' : '42\tok\n');
    });
    return {} as import('node:child_process').ChildProcess;
  } });
  const manager = new SessionManager({ spawn: () => { term = new Fake(); return term; },
    startTime: () => 'start', signal: () => {}, delay: () => {},
    output: (_sid, _seq, bytes) => output.push(bytes.toString()) });
  assert.equal(await manager.importTmux(tmux, 'ok', 'ok'), 'ok');
  assert.equal(checks, 3); assert.deepEqual(output, []);
  manager.shutdown();
});

test('tmux import gives up after a bounded wait when the client never registers', async () => {
  const { Tmux } = await import('../src/tmux.js');
  let checks = 0;
  const tmux = new Tmux({ binary: '/bin/tmux', execFile: (_file, args, _opts, cb) => {
    if (args[0] === 'list-clients') checks++;
    queueMicrotask(() => cb(null, ''));
    return {} as import('node:child_process').ChildProcess;
  } });
  const manager = new SessionManager({ spawn: () => new Fake(),
    startTime: () => 'start', signal: () => {}, delay: () => {} });
  assert.equal(await manager.importTmux(tmux, 'ok', 'ok'), 'failed');
  assert.equal(checks, 20); assert.deepEqual(manager.list(), []);
  manager.shutdown();
});

test('real ps identity and exit prevent signals', async () => {
  const { processStartTime } = await import('../src/session-manager.js');
  const actual = await processStartTime(process.pid);
  if (!actual) return;
  const terminal = new Fake(); terminal.pid = process.pid;
  const signals: string[] = []; let later = () => {};
  const manager = new SessionManager({ spawn: () => terminal, signal: (_pid, sig) => signals.push(sig),
    delay: fn => { later = fn; } });
  const session = manager.create()!;
  manager.close(session.id);
  for (let i = 0; i < 100 && !signals.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(signals, ['SIGHUP']);
  terminal.exit({ exitCode: 0 }); later();
  assert.deepEqual(signals, ['SIGHUP']);
  const mismatch = new SessionManager({ spawn: () => terminal, startTime: () => actual + ' mismatch',
    signal: () => { throw new Error('must not signal'); }, delay: () => {} });
  const second = mismatch.create()!;
  (mismatch as any).opts.startTime = processStartTime;
  mismatch.close(second.id);
  manager.shutdown(); mismatch.shutdown();
});

test('unknown tmux polls preserve the tab; three definitive misses detach it', async () => {
  const { Tmux } = await import('../src/tmux.js');
  let calls = 0; let tick: (() => void) | undefined;
  const original = globalThis.setInterval;
  globalThis.setInterval = ((fn: () => void) => {
    tick = fn; return { unref() {} } as unknown as NodeJS.Timeout;
  }) as typeof setInterval;
  const tmux = new Tmux({ binary: '/bin/tmux', execFile: (_file, args, _opts, cb) => {
    queueMicrotask(() => {
      if (args[0] === 'list-clients' && ++calls === 2) cb(new Error('failed'), '');
      else if (args[0] === 'list-clients' && calls > 2) cb(null, '');
      else cb(null, args[0] === 'list-clients' ? '42\tok\n' : '');
    });
    return {} as import('node:child_process').ChildProcess;
  } });
  const manager = new SessionManager({ spawn: () => new Fake(), startTime: () => 'start',
    signal: () => {}, delay: () => {} });
  try {
    assert.equal(await manager.importTmux(tmux, 'ok', 'ok'), 'ok');
    tick!();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(manager.list().length, 1);
    for (let i = 0; i < 2; i++) { tick!(); await new Promise(resolve => setImmediate(resolve)); assert.equal(manager.list().length, 1); }
    tick!(); await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(manager.list(), []);
  } finally { globalThis.setInterval = original; manager.shutdown(); }
});

test('device budget ignores wall-clock jumps', async () => {
  const { LatchServer } = await import('../src/server.js');
  const { Store } = await import('../src/store.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'latch-budget-'));
  const server = new LatchServer({ origin: 'https://mac.example.ts.net', port: 0, store: new Store(dir) });
  const now = Date.now;
  try {
    for (let i = 0; i < 4; i++) assert((server as any).budget('device'));
    Date.now = () => now() + 60_000;
    assert.equal((server as any).budget('device'), false);
  } finally { Date.now = now; await server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('successful tmux verification discards earlier bytes and stops polling on close', async () => {
  const { Tmux } = await import('../src/tmux.js');
  let verify: ((error: Error | null, stdout: string) => void) | undefined;
  let term!: Fake;
  const tmux = new Tmux({ binary: '/bin/tmux', execFile: (_file, args, _opts, cb) => {
    if (args[0] === 'has-session') queueMicrotask(() => cb(null, ''));
    else verify = cb;
    return {} as import('node:child_process').ChildProcess;
  } });
  const manager = new SessionManager({ spawn: () => term = new Fake(), startTime: () => 'start', signal: () => {}, delay: () => {} });
  const importing = manager.importTmux(tmux, 'ok', 'ok');
  await new Promise(resolve => setImmediate(resolve));
  term.data('before'); verify!(null, '42\tok\n');
  assert.equal(await importing, 'ok');
  term.data('after');
  const sid = manager.list()[0].id; const replay: string[] = [];
  manager.replay(sid, undefined, (_seq, data) => replay.push(data.toString()));
  assert.deepEqual(replay, ['after']);
  assert((manager as any).pollTimer);
  manager.close(sid);
  assert.equal((manager as any).pollTimer, undefined);
  manager.shutdown();
});

test('tmux accepts dotted pane paths and rejects unsafe paths', async () => {
  const { Tmux } = await import('../src/tmux.js');
  let output = '/dev/pts/tty.1\n';
  const tmux = new Tmux({ binary: '/bin/tmux', execFile: (_f, _a, _o, cb) => {
    queueMicrotask(() => cb(null, output)); return {} as import('node:child_process').ChildProcess;
  } });
  assert.deepEqual(await tmux.panes(), ['/dev/pts/tty.1']);
  output = '/dev/pts/bad path\n';
  assert.equal(await tmux.panes(), undefined);
});


test('slow process identity lookup does not block timers', async () => {
  const { processStartTime } = await import('../src/session-manager.js');
  let complete: ((error: null, stdout: string, stderr: string) => void) | undefined;
  const run = ((_file: unknown, _args: unknown, _options: unknown, callback: typeof complete) => {
    complete = callback;
    return {};
  }) as unknown as typeof import('node:child_process').execFile;
  const pending = processStartTime(123, run);
  let serviced = false;
  await new Promise<void>(resolve => setTimeout(() => { serviced = true; resolve(); }, 0));
  assert(serviced);
  complete!(null, 'start time\n', '');
  assert.equal(await pending, 'start time');
});

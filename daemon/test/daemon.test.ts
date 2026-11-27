import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, rmSync, chmodSync, symlinkSync, unlinkSync,
  writeFileSync, existsSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { once as nodeOnce } from 'node:events';
import { request } from 'node:http';
import { connect } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { createTerminal } from '../src/pty.js';
import WebSocket from 'ws';
import * as pty from 'node-pty';
import { fileURLToPath } from 'node:url';
import { LatchServer, type Terminal } from '../src/server.js';
import { resolveHost, validateOrigin } from '../src/bind.js';
import { Pairing, formatCode } from '../src/pairing.js';
import { Store, hashToken } from '../src/store.js';

const once: typeof nodeOnce = ((emitter: any, event: string | symbol) =>
  nodeOnce(emitter, event, { signal: AbortSignal.timeout(7000) })) as typeof nodeOnce;
const sockets = new Set<WebSocket>();
afterEach(() => { for (const ws of sockets) ws.terminate(); sockets.clear(); });
function waitForFrame(ws: WebSocket, predicate: (frame: any) => boolean, ms = 3000): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error('Timed out waiting for frame')); }, ms);
    const cleanup = () => { clearTimeout(timer); ws.off('message', onMessage); ws.off('close', onClose); ws.off('error', onError); };
    const onMessage = (data: WebSocket.RawData) => {
      try { const frame = JSON.parse(data.toString()); if (predicate(frame)) { cleanup(); resolve(frame); } }
      catch (error) { cleanup(); reject(error); }
    };
    const onClose = () => { cleanup(); reject(new Error('Socket closed waiting for frame')); };
    const onError = (error: Error) => { cleanup(); reject(error); };
    ws.on('message', onMessage); ws.on('close', onClose); ws.on('error', onError);
  });
}
const origin = 'https://mac.tailnet.ts.net';
class FakeTerminal implements Terminal {
  data = (_: string) => {};
  writes: string[] = [];
  sizes: number[][] = [];
  killed = 0;
  onData(cb: (data: string) => void) { this.data = cb; }
  onExit(_cb: (event: { exitCode: number }) => void) {}
  write(data: string) { this.writes.push(data); }
  resize(cols: number, rows: number) { this.sizes.push([cols, rows]); }
  kill() { this.killed++; }
}
async function fixture(fn: (ctx: { server: LatchServer; store: Store; terminal: FakeTerminal;
  url: string; dir: string; notices: string[][] }) => Promise<void>, delivered = true) {
  const dir = mkdtempSync(join(tmpdir(), 'latch-test-'));
  const store = new Store(dir);
  const terminal = new FakeTerminal();
  const notices: string[][] = [];
  const server = new LatchServer({ origin, host: '127.0.0.1', port: 0, store, terminal,
    uiDir: join(dir, 'no-ui'), authTimeout: 100, notify: (...args) => { notices.push(args); return delivered; } });
  try {
    const addr = await server.listen();
    assert(addr && typeof addr !== 'string');
    assert.equal(addr.address, '127.0.0.1');
    await fn({ server, store, terminal, url: `http://127.0.0.1:${addr.port}`, dir, notices });
  } finally { await server.close(); rmSync(dir, { recursive: true, force: true }); }
}
function http(url: string, method: string, path: string, body = '',
  headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string; headers: import('node:http').IncomingHttpHeaders }>(
    (resolve, reject) => {
      const req = request(url + path, { method, signal: AbortSignal.timeout(7000), headers: { host: new URL(origin).host,
        origin, ...headers } }, res => {
        let text = '';
        res.on('data', chunk => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode!, body: text, headers: res.headers }));
      });
      req.on('error', reject);
      req.end(body);
    });
}
function open(url: string, headers: Record<string, string> = {}) {
  const ws = new WebSocket(url.replace('http:', 'ws:'), { headers: { host: new URL(origin).host,
    origin, ...headers } });
  sockets.add(ws);
  return ws;
}
const next = (ws: WebSocket) => waitForFrame(ws, () => true);
async function authenticated(url: string, token: string) {
  const ws = open(url);
  await once(ws, 'open');
  const ready = waitForFrame(ws, frame => frame.t === 'ready');
  ws.send(JSON.stringify({ t: 'auth', token }));
  ws.send(JSON.stringify({ t: 'hello' }));
  assert.deepEqual(await ready, { t: 'ready' });
  return ws;
}
async function createSession(ws: WebSocket) {
  const response = waitForFrame(ws, frame => frame.t === 'sessions');
  ws.send(JSON.stringify({ t: 'create' }));
  return (await response).sessions.at(-1).id as string;
}
function attach(ws: WebSocket, sid: string) { ws.send(JSON.stringify({ t: 'attach', sid })); }

test('binding and origins fail closed', () => {
  assert.equal(resolveHost(), '127.0.0.1');
  for (const host of ['0.0.0.0', '::', '192.168.1.5', '1.2.3.4', '100.64.0.1']) {
    assert.throws(() => resolveHost(host));
  }
  assert.equal(validateOrigin(origin).origin, origin);
  for (const value of ['http://x.ts.net', 'https://evil.example', `${origin}/`,
    `${origin}:443`, 'https://u:p@mac.tailnet.ts.net']) assert.throws(() => validateOrigin(value));
  assert.throws(() => validateOrigin(origin, true));
});

test('code format, distribution smoke test, monotonic expiry, and single use', () => {
  assert.equal(formatCode(0), '000000');
  const counts = Array(10).fill(0) as number[];
  for (let i = 0; i < 100_000; i++) {
    const code = formatCode(randomInt(1_000_000));
    assert.match(code, /^\d{6}$/);
    counts[Number(code[0])]++;
  }
  assert(counts.every(count => count > 9000 && count < 11000));
  let now = 0n;
  const pairing = new Pairing(() => now);
  let value = pairing.open();
  now += 120_000_000_000n;
  assert.equal(pairing.attempt(value), false);
  value = pairing.open();
  assert(pairing.attempt(value));
  assert.equal(pairing.attempt(value), false);
});

test('five malformed attempts burn window and errors are uniform', () => {
  const pairing = new Pairing();
  const value = pairing.open();
  for (const bad of [null, {}, { ...value, code: 123 },
    { ...value, secret: 'bad' }, { ...value, code: 'bad' }]) {
    assert.equal(pairing.attempt(bad), false);
  }
  assert.equal(pairing.attempt(value), false);
});

test('store uses private modes, raw token digest and refuses corrupt or unsafe files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-test-'));
  try {
    const store = new Store(dir);
    const { token, device } = store.add();
    const file = readFileSync(store.path, 'utf8');
    assert(!file.includes(token));
    assert(file.includes(hashToken(token)));
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(statSync(store.path).mode & 0o777, 0o600);
    assert(store.authenticate(token));
    assert.equal(store.authenticate(device.hash), undefined);
    assert.equal(store.authenticate(token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A')),
      undefined);
    chmodSync(store.path, 0o644);
    assert.throws(() => new Store(dir));
    chmodSync(store.path, 0o600);
    writeFileSync(store.path, '{broken');
    assert.throws(() => new Store(dir));
    unlinkSync(store.path);
    const target = join(dir, 'valid.json');
    writeFileSync(target, '[]', { mode: 0o600 });
    symlinkSync(target, store.path);
    assert.throws(() => new Store(dir), (error: any) => error.code === 'ELOOP');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('routes, host, origin, uniform errors and no-store headers', async () => fixture(async ctx => {
  const value = ctx.server.openPairing();
  for (const [method, path] of [['POST', '/pair/extra'], ['PUT', '/pair'],
    ['GET', '/../devices.json']]) assert.equal((await http(ctx.url, method, path)).status, 404);
  assert.equal((await http(ctx.url, 'POST', '/pair', '{}', { host: 'evil.example' })).status, 404);
  for (const wrong of ['null', `${origin}.evil`, `${origin}.`, 'http://mac.tailnet.ts.net',
    `${origin}:444`, 'https://tailnet.ts.net']) {
    assert.equal((await http(ctx.url, 'POST', '/pair', '{}', { origin: wrong })).status, 403);
  }
  const wrong = await http(ctx.url, 'POST', '/pair', JSON.stringify({ ...value, code: 'bad' }));
  const malformed = await http(ctx.url, 'POST', '/pair', '{');
  assert.equal(wrong.body, malformed.body);
  assert.equal(wrong.headers['cache-control'], 'no-store');
  assert.match(String(wrong.headers['content-security-policy']), /frame-ancestors 'none'/);
  assert.equal(wrong.headers['referrer-policy'], 'no-referrer');
  const ok = await http(ctx.url, 'POST', '/pair', JSON.stringify(value));
  assert.equal(ok.status, 200);
  assert.equal((await http(ctx.url, 'POST', '/pair', JSON.stringify(value))).body, wrong.body);
}));


test('missing UI directory returns 404', async () => fixture(async ctx => {
  assert.equal((await http(ctx.url, 'GET', '/')).status, 404);
}));

test('default UI directory is optional', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-default-ui-'));
  const candidates = ['../../dist/client', '../../dist'].map(path => fileURLToPath(new URL(path, import.meta.url)));
  const selected = candidates.find(existsSync);
  const server = new LatchServer({ origin, port: 0, store: new Store(dir), terminal: new FakeTerminal() });
  try {
    const addr = await server.listen(); assert(addr && typeof addr !== 'string');
    const response = await http(`http://127.0.0.1:${addr.port}`, 'GET', '/');
    const index = selected && join(selected, 'index.html');
    assert.equal(response.status, index && existsSync(index) ? 200 : 404);
    if (index && existsSync(index)) assert.equal(response.body, readFileSync(index, 'utf8'));
  } finally { await server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('parallel pairing produces at most one token', async () => fixture(async ctx => {
  const value = ctx.server.openPairing();
  const results = await Promise.all(Array.from({ length: 8 }, () =>
    http(ctx.url, 'POST', '/pair', JSON.stringify(value))));
  assert.equal(results.filter(result => result.status === 200).length, 1);
  assert.equal(ctx.store.list().length, 1);
}));

test('spoofed allowed origin is not authentication; pre-auth never touches PTY', async () =>
  fixture(async ctx => {
    ctx.terminal.data('private');
    const ws = open(ctx.url);
    await once(ws, 'open');
    const frames: string[] = [];
    ws.on('message', data => frames.push(data.toString()));
    ws.send(JSON.stringify({ t: 'attach' }));
    await once(ws, 'close');
    assert.deepEqual(frames, []);
    assert.deepEqual(ctx.terminal.writes, []);
  }));

test('attach replay, notifications and revoke wipe scrollback', async () => fixture(async ctx => {
  const { token, device } = ctx.store.add();
  const ws = await authenticated(ctx.url, token);
  const sid = await createSession(ws);
  ctx.terminal.data('canary');
  const replay = waitForFrame(ws, f => f.t === 'output');
  attach(ws, sid);
  assert.equal(Buffer.from((await replay).data, 'base64').toString(), 'canary');
  assert(ctx.notices.some(n => n[0] === 'attach' && n[1] === device.id && !n.includes(token)));
  const closed = once(ws, 'close');
  assert(ctx.server.revoke('--all'));
  await closed;
  assert.equal(ctx.store.authenticate(token), undefined);
  const ws2 = await authenticated(ctx.url, ctx.store.add().token);
  const frames: any[] = [];
  ws2.on('message', data => frames.push(JSON.parse(data.toString())));
  attach(ws2, sid);
  const listed = waitForFrame(ws2, f => f.t === 'sessions');
  ws2.send(JSON.stringify({ t: 'list' }));
  await listed;
  assert(!frames.some(f => f.t === 'output'));
}));

test('unauthenticated sockets time out and ninth socket is rejected', async () =>
  fixture(async ctx => {
    const closes: Promise<any>[] = [];
    for (let i = 0; i < 8; i++) { const ws = open(ctx.url); await once(ws, 'open'); closes.push(once(ws, 'close')); }
    const ninth = open(ctx.url);
    ninth.on('error', () => {});
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for ninth socket')), 3000);
      ninth.once('close', () => { clearTimeout(timer); resolve(); });
    });
    await Promise.all(closes);
  }));

test('bad bodies consume budget and pair notices omit credentials', async () => fixture(async ctx => {
  const value = ctx.server.openPairing();
  const bad = ['{', '', JSON.stringify({ ...value, code: 123 }), '{}',
    JSON.stringify({ ...value, secret: 'wrong' })];
  const errors = await Promise.all(bad.map(async body => (await http(ctx.url, 'POST', '/pair', body)).body));
  assert(errors.every(body => body === errors[0]));
  assert.equal((await http(ctx.url, 'POST', '/pair', JSON.stringify(value))).body, errors[0]);
  const fresh = ctx.server.openPairing();
  const response = await http(ctx.url, 'POST', '/pair', JSON.stringify(fresh));
  assert.equal(response.status, 200);
  const { token, id } = JSON.parse(response.body);
  assert(ctx.notices.some(n => n[0] === 'pair' && n[1] === id));
  assert(!JSON.stringify(ctx.notices).includes(token));
  assert(!JSON.stringify(ctx.notices).includes(fresh.secret));
}));

test('invalid first frames, binary frames and oversized frames never write to PTY', async () =>
  fixture(async ctx => {
    for (const payload of [JSON.stringify({ t: 'input', data: 'eA==' }), Buffer.from('binary'),
      'x'.repeat(65537)]) {
      const ws = open(ctx.url);
      await once(ws, 'open');
      ws.send(payload);
      await once(ws, 'close');
    }
    assert.deepEqual(ctx.terminal.writes, []);
  }));

test('invalid resize and input rate are rejected', async () => fixture(async ctx => {
  const ws = await authenticated(ctx.url, ctx.store.add().token);
  const sid = await createSession(ws);
  attach(ws, sid);
  for (const cols of [0, -1, 99999, '40']) {
    const response = waitForFrame(ws, f => f.t === 'error');
    ws.send(JSON.stringify({ t: 'resize', sid, cols, rows: 24 }));
    assert.equal((await response).code, 'no_session');
  }
  assert.deepEqual(ctx.terminal.sizes, []);
  // Excess input is dropped (the socket must stay up so key-repeat cannot disconnect the phone).
  for (let i = 0; i < 33; i++) ws.send(JSON.stringify({ t: 'input', sid, data: 'eA==' }));
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(ctx.terminal.writes.length, 32);
  assert.equal(ws.readyState, WebSocket.OPEN);
}));

test('upgrade rejects wrong host and origin', async () => fixture(async ctx => {
  for (const headers of [{ host: 'evil.example' }, { origin: 'https://evil.example' }] as
    Record<string, string>[]) {
    const ws = open(ctx.url, headers);
    ws.on('error', () => {});
    const [, response] = await once(ws, 'unexpected-response');
    assert.equal((response as import('node:http').IncomingMessage).statusCode, 404);
    ws.terminate();
  }
}));

test('incomplete bodies do not consume attempts; completed failures do', async () => fixture(async ctx => {
  const value = ctx.server.openPairing();
  const holder = request(ctx.url + '/pair', { method: 'POST', signal: AbortSignal.timeout(7000), headers: {
    host: new URL(origin).host, origin, 'content-length': '100' } });
  holder.on('error', () => {});
  holder.write('{}');
  for (let i = 0; i < 5; i++) assert.equal((await http(ctx.url, 'POST', '/pair', '{}')).status, 403);
  holder.end(' '.repeat(98));
  assert.equal((await http(ctx.url, 'POST', '/pair', JSON.stringify(value))).status, 403);
  const fresh = ctx.server.openPairing();
  const slow = request(ctx.url + '/pair', { method: 'POST', signal: AbortSignal.timeout(7000), headers: {
    host: new URL(origin).host, origin, 'content-length': '100' } });
  slow.on('error', () => {});
  slow.write('{');
  const results = await Promise.all(Array.from({ length: 5 }, () =>
    http(ctx.url, 'POST', '/pair', JSON.stringify(fresh))));
  assert.equal(results.filter(x => x.status === 200).length, 1);
  slow.destroy();
}));

test('split correct posts produce one token', async () => fixture(async ctx => {
  const value = ctx.server.openPairing();
  const body = JSON.stringify(value);
  const send = () => new Promise<number>((resolve, reject) => {
    const req = request(ctx.url + '/pair', { method: 'POST', signal: AbortSignal.timeout(7000), headers: {
      host: new URL(origin).host, origin, 'content-length': String(Buffer.byteLength(body)) } }, res => {
      res.resume(); res.on('end', () => resolve(res.statusCode!));
    });
    req.on('error', reject);
    req.write(body.slice(0, 2));
    setTimeout(() => req.end(body.slice(2)), 80);
  });
  const results: number[] = [];
  for (let i = 0; i < 4; i++) results.push(...await Promise.all(Array.from({ length: 5 }, send)));
  assert.equal(results.filter(status => status === 200).length, 1);
  assert.equal(ctx.store.list().length, 1);
}));

test('half-open connections count against the unauthenticated limit', async () => fixture(async ctx => {
  const port = Number(new URL(ctx.url).port);
  const sockets = [];
  for (let i = 0; i < 8; i++) {
    const socket = connect(port, '127.0.0.1');
    await once(socket, 'connect');
    socket.write('GET / HTTP/1.1\r\n');
    sockets.push(socket);
  }
  const ninth = connect(port, '127.0.0.1');
  ninth.on('error', () => {});
  try { await once(ninth, 'close'); }
  finally { ninth.destroy(); sockets.forEach(socket => socket.destroy()); }
}));

test('UI snapshot excludes unsafe paths and provides security headers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-ui-'));
  const home = mkdtempSync(join(tmpdir(), 'latch-home-'));
  writeFileSync(join(dir, 'index.html'), '<h1>phone</h1>');
  writeFileSync(join(dir, '.hidden'), 'hidden');
  symlinkSync(join(home, 'devices.json'), join(dir, 'escape.json'));
  const server = new LatchServer({ origin, port: 0, store: new Store(home), terminal: new FakeTerminal(), uiDir: dir });
  try {
    const addr = await server.listen(); assert(addr && typeof addr !== 'string');
    assert.equal(addr.address, '127.0.0.1');
    const url = `http://127.0.0.1:${addr.port}`;
    for (const path of ['/..%2fdevices.json', '/%2e%2e/devices.json', '/a%5cb', '/%00', '/.hidden', '/escape.json']) {
      assert.equal((await http(url, 'GET', path)).status, 404, path);
    }
    assert.equal((await http(url, 'GET', '/', '', { host: 'evil.example' })).status, 404);
    for (const method of ['GET', 'HEAD']) {
      const response = await http(url, method, '/somewhere');
      assert.equal(response.status, 200);
      assert.equal(response.headers['cache-control'], 'no-cache');
      assert.equal(response.headers['x-content-type-options'], 'nosniff');
      assert.equal(response.headers['x-frame-options'], 'DENY');
      assert.equal(response.headers['referrer-policy'], 'no-referrer');
      assert.match(String(response.headers['content-security-policy']), /style-src 'self' 'unsafe-inline'/);
      assert.match(String(response.headers['content-security-policy']), /script-src 'self'/);
    }
  } finally { await server.close(); rmSync(dir, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
});

test('pair with piped stdout creates no store or secret', () => {
  if (process.getuid?.() === 0) return;
  const dir = join(mkdtempSync(join(tmpdir(), 'latch-cli-')), 'home');
  try {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'pair'], {
      cwd: process.cwd(), env: { ...process.env, LATCH_HOME: dir }, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /admin controlling TTY/);
    assert.throws(() => readFileSync(join(dir, 'devices.json')));
  } finally { rmSync(join(dir, '..'), { recursive: true, force: true }); }
});

test('auth deadline is not extended by partial frame bytes', async () => fixture(async ctx => {
  const ws = open(ctx.url);
  await once(ws, 'open');
  const closed = once(ws, 'close');
  const socket = (ws as any)._socket as import('node:net').Socket;
  const start = Date.now();
  socket.write(Buffer.from([0x81, 0xfe, 0x01, 0x00, 1, 2, 3, 4]));
  const interval = setInterval(() => socket.write(Buffer.from([0])), 20);
  try {
    await closed;
    assert(Date.now() - start < 300);
  } finally { clearInterval(interval); ws.terminate(); }
}));

test('pair body deadline is absolute and overflow destroys the socket', async () => fixture(async ctx => {
  const value = ctx.server.openPairing();
  for (const overflow of [true, false]) {
    const req = request(ctx.url + '/pair', { method: 'POST', signal: AbortSignal.timeout(7000), headers: {
      host: new URL(origin).host, origin, 'transfer-encoding': 'chunked' } });
    const closed = new Promise<void>((resolve, reject) => {
      let reset = false;
      req.on('response', () => reject(new Error('Unexpected response')));
      req.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ECONNRESET') reject(error);
        else reset = true;
      });
      req.on('close', () => {
        if (reset) resolve();
        else reject(new Error('Request closed without a reset'));
      });
    });
    let interval: NodeJS.Timeout | undefined;
    if (overflow) req.write('x'.repeat(2049));
    else { req.write('{'); interval = setInterval(() => req.write(' '), 200); }
    const started = Date.now();
    try { await Promise.race([closed, new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for request close')), 7000);
      timer.unref();
    })]); } finally { if (interval) clearInterval(interval); req.destroy(); }
    if (!overflow) assert(Date.now() - started < 6500);
    assert.equal((ctx.server as any).pairing.window.failures, 0);
  }
  assert.equal((await http(ctx.url, 'POST', '/pair', JSON.stringify(value))).status, 200);
}));

test('close wipes in-memory pairing buffers and does not persist canaries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-wipe-'));
  const pairing = new Pairing();
  const value = pairing.open();
  const saved = (pairing as any).window;
  const server = new LatchServer({ origin, port: 0, store: new Store(dir), terminal: new FakeTerminal(), uiDir: join(dir, 'no-ui') });
  await server.listen();
  server.openPairing();
  await server.close();
  pairing.close();
  assert(saved.secret.every((b: number) => b === 0));
  assert(saved.code.every((b: number) => b === 0));
  for (const name of (await import('node:fs')).readdirSync(dir)) {
    const data = readFileSync(join(dir, name), 'utf8');
    assert(!data.includes(value.secret));
    assert(!data.includes(value.code));
  }
  rmSync(dir, { recursive: true, force: true });
});

test('pair notification precedes response and credentials are never logged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-log-'));
  const logs: string[] = [];
  const oldLog = console.log, oldError = console.error;
  console.log = console.error = (...args: unknown[]) => { logs.push(args.join(' ')); };
  let noticed = false;
  const server = new LatchServer({ origin, port: 0, store: new Store(dir), terminal: new FakeTerminal(),
    uiDir: join(dir, 'no-ui'), notify: () => { noticed = true; return true; } });
  try {
    const addr = await server.listen(); assert(addr && typeof addr !== 'string');
    const value = server.openPairing();
    const response = await http(`http://127.0.0.1:${addr.port}`, 'POST', '/pair', JSON.stringify(value));
    assert(noticed);
    const { token } = JSON.parse(response.body);
    for (const secret of [value.secret, value.code, token]) assert(!logs.join('\n').includes(secret));
  } finally {
    await server.close(); console.log = oldLog; console.error = oldError;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('control pair without admin TTY never returns or logs credentials', async () => {
  if (process.getuid?.() === 0) return;
  const dir = mkdtempSync(join(tmpdir(), 'latch-control-'));
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'start',
    '--origin', origin, '--port', String(20000 + randomInt(20000)), '--ui-dir', join(dir, 'no-ui')], {
    cwd: process.cwd(), env: { ...process.env, LATCH_HOME: dir, LATCH_SERVED_PTY: '1' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', data => { output += data.toString(); });
  child.stderr.on('data', data => { output += data.toString(); });
  try {
    const socketPath = join(dir, 'control.sock');
    for (let i = 0; i < 100 && !(await import('node:fs')).existsSync(socketPath); i++) {
      if (child.exitCode !== null) throw new Error(`Daemon failed: ${output}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const socket = connect(socketPath);
    let reply = '';
    socket.on('data', data => { reply += data.toString(); });
    await once(socket, 'connect');
    socket.end('{"command":"pair"}\n');
    await once(socket, 'close');
    assert.deepEqual(JSON.parse(reply), { error: 'Admin TTY unavailable' });
    for (const extra of [{ ttyPath: '/dev/ttys001' }, { extra: true }]) {
      const other = connect(socketPath); let result = '';
      other.on('data', data => { result += data.toString(); });
      await once(other, 'connect');
      other.end(JSON.stringify({ command: 'pair', ...extra }) + '\n');
      await once(other, 'close');
      assert.deepEqual(JSON.parse(result), { error: 'Invalid command' });
    }
    assert(!/#[s]=|Pairing code|[A-Za-z0-9_-]{43}/.test(reply + output));
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'devices.json'), 'utf8')), []);
  } finally {
    child.kill('SIGTERM');
    if (child.exitCode === null) await once(child, 'exit');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('control pairing rejects served PTY and writes credentials only to verified admin TTY', async () => {
  if (process.getuid?.() === 0) return;
  const dir = mkdtempSync(join(tmpdir(), 'latch-admin-'));
  const { token } = new Store(dir).add();
  const script = join(dir, 'shell-control.cjs');
  writeFileSync(script, `const s = require('node:net').connect(${JSON.stringify(join(dir, 'control.sock'))});
let reply = '';
s.on('connect', () => s.write(JSON.stringify({command:'pair', ttyPath:require('node:child_process').execFileSync('/usr/bin/tty', {encoding:'utf8', stdio:['inherit','pipe','pipe']}).trim()}) + '\\n'));
s.on('data', chunk => { reply += chunk; });
s.on('end', () => console.log('CONTROL_REPLY=' + reply.trim()));
s.on('error', error => { console.error(error); process.exitCode = 1; });\n`);
  const port = 20000 + randomInt(20000);
  const admin = pty.spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'start',
    '--origin', 'http://localhost:8787', '--port', String(port), '--allow-loopback', '--ui-dir', join(dir, 'no-ui')], {
    cwd: process.cwd(), name: 'xterm-256color', cols: 100, rows: 40,
    env: { ...process.env, LATCH_HOME: dir, SHELL: '/bin/sh', LATCH_SERVED_PTY: '' } as Record<string, string> });
  let adminOutput = '';
  let exited = false;
  const adminExit = new Promise<void>(resolve => admin.onExit(() => { exited = true; resolve(); }));
  admin.onData(data => { adminOutput += data; });
  const waitFor = async (predicate: () => boolean) => {
    for (let i = 0; i < 250; i++) {
      if (predicate()) return;
      if (exited) throw new Error(`Daemon exited: ${adminOutput}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(`Timed out waiting for daemon: ${adminOutput}`);
  };
  let ws: WebSocket | undefined;
  let replay: WebSocket | undefined;
  try {
    await waitFor(() => adminOutput.includes('Listening on'));
    const url = `http://127.0.0.1:${port}`;
    const login = async (deviceToken: string) => {
      const socket = new WebSocket(url.replace('http:', 'ws:'), { origin: 'http://localhost:8787' });
      await once(socket, 'open');
      const ready = waitForFrame(socket, frame => frame.t === 'ready');
      socket.send(JSON.stringify({ t: 'auth', token: deviceToken }));
      socket.send(JSON.stringify({ t: 'hello' }));
      await ready;
      return socket;
    };
    ws = await login(token);
    let shellOutput = '';
    ws.on('message', data => {
      const frame = JSON.parse(data.toString());
      if (frame.t === 'output') shellOutput += Buffer.from(frame.data, 'base64').toString();
    });
    const sid = await createSession(ws);
    attach(ws, sid);
    ws.send(JSON.stringify({ t: 'input', sid, data: Buffer.from(`${process.execPath} ${script}\n`).toString('base64') }));
    await waitFor(() => shellOutput.includes('CONTROL_REPLY={"error":"Invalid command"}'));
    assert(!/Pairing code: \d{3}-\d{3}/.test(adminOutput));
    const control = connect(join(dir, 'control.sock'));
    let reply = '';
    control.on('data', data => { reply += data.toString(); });
    await once(control, 'connect');
    control.end(JSON.stringify({ command: 'pair' }) + '\n');
    await once(control, 'close');
    assert.deepEqual(JSON.parse(reply), { ok: true });
    await waitFor(() => /Pairing code: \d{3}-\d{3}/.test(adminOutput));
    const code = adminOutput.match(/Pairing code: (\d{3}-\d{3})/)![1].replace('-', '');
    assert.match(adminOutput, /[▀▄█]/);
    assert(!shellOutput.includes(code));
    // The shell prompt shows the host name, which on CI machines is long enough to look like a token.
    const unprompted = (output: string) => output.replaceAll(hostname().split('.')[0]!, 'host');
    assert(!/#s=|Pairing code:|[A-Za-z0-9_-]{43}/.test(unprompted(shellOutput)));
    replay = await login(new Store(dir).add().token);
    let scrollback = '';
    replay.on('message', data => {
      const frame = JSON.parse(data.toString());
      if (frame.t === 'output') scrollback += Buffer.from(frame.data, 'base64').toString();
    });
    attach(replay, sid);
    await waitFor(() => scrollback.includes('CONTROL_REPLY={"error":"Invalid command"}'));
    assert(!scrollback.includes(code));
    assert(!/#s=|Pairing code:|[A-Za-z0-9_-]{43}/.test(unprompted(scrollback)));
  } finally {
    ws?.terminate(); replay?.terminate();
    if (!exited) {
      admin.kill('SIGTERM');
      await Promise.race([adminExit, new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for admin exit')), 3000);
        timer.unref();
      })]);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});


test('authenticated clients cannot affect or read the terminal until hello and session attach', async () => fixture(async ctx => {
  const creator = await authenticated(ctx.url, ctx.store.add().token);
  const sid = await createSession(creator);
  const ws = open(ctx.url);
  await once(ws, 'open');
  const denied = waitForFrame(ws, f => f.t === 'error');
  ws.send(JSON.stringify({ t: 'auth', token: ctx.store.add().token }));
  ws.send(JSON.stringify({ t: 'input', sid, data: 'eA==' }));
  assert.equal((await denied).code, 'no_session');
  const other = await authenticated(ctx.url, ctx.store.add().token);
  const frames: any[] = [];
  other.on('message', data => frames.push(JSON.parse(data.toString())));
  ctx.terminal.data('private terminal output');
  for (const message of [{ t: 'input', sid, data: 'eA==' }, { t: 'resize', sid, cols: 80, rows: 24 }]) {
    const response = waitForFrame(other, f => f.t === 'error');
    other.send(JSON.stringify(message));
    assert.equal((await response).code, 'no_session');
  }
  assert(!frames.some(frame => frame.t === 'output'));
  assert.deepEqual(ctx.terminal.writes, []);
  assert.deepEqual(ctx.terminal.sizes, []);
  const replay = waitForFrame(creator, f => f.t === 'output');
  attach(creator, sid);
  assert.equal(Buffer.from((await replay).data, 'base64').toString(), 'private terminal output');
}));

test('attach notifies before replay and second hello is rejected', async () => fixture(async ctx => {
  const ws = await authenticated(ctx.url, ctx.store.add().token);
  const sid = await createSession(ws);
  ctx.terminal.data('replay');
  const originalSend = (ctx.server as any).send.bind(ctx.server);
  (ctx.server as any).send = (socket: WebSocket, message: any) => {
    if (message.t === 'output') assert.equal(ctx.notices.filter(n => n[0] === 'session-attach').length, 1);
    originalSend(socket, message);
  };
  const replay = waitForFrame(ws, f => f.t === 'output');
  attach(ws, sid);
  assert.equal(Buffer.from((await replay).data, 'base64').toString(), 'replay');
  const closed = once(ws, 'close');
  ws.send(JSON.stringify({ t: 'hello' }));
  await closed;
  assert.equal(ctx.notices.filter(n => n[0] === 'attach').length, 1);
}));

test('serve withdrawal closes sockets, wipes rings and blocks phone paths until recovery', async () => fixture(async ctx => {
  const ws = await authenticated(ctx.url, ctx.store.add().token);
  const sid = await createSession(ws);
  ctx.terminal.data('withdrawn canary');
  const closed = once(ws, 'close');
  ctx.server.setPhoneWithdrawn(true);
  await closed;
  assert.throws(() => ctx.server.openPairing());
  const rejected = await http(ctx.url, 'POST', '/pair', '{}');
  assert.equal(rejected.status, 403);
  ctx.server.setPhoneWithdrawn(false);
  const replacement = await authenticated(ctx.url, ctx.store.add().token);
  const response = waitForFrame(replacement, f => f.t === 'sessions');
  replacement.send(JSON.stringify({ t: 'list' }));
  assert((await response).sessions.some((session: any) => session.id === sid));
  const replay: string[] = [];
  (ctx.server as any).sessions.replay(sid, undefined, (_seq: number, data: Buffer) => replay.push(data.toString()));
  assert.deepEqual(replay, []);
}));

test('served shell receives only the allow-listed environment', async () => {
  const keys = ['AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN', 'SSH_AUTH_SOCK'];
  const previous = keys.map(key => process.env[key]);
  for (const key of keys) process.env[key] = 'latch-secret-canary';
  const shell = createTerminal();
  try {
    let output = '';
    const finished = new Promise<void>(resolve => shell.onExit(() => resolve()));
    shell.onData(data => { output += data.toString(); });
    shell.write('env\nexit\n');
    await finished;
    assert.match(output, /LATCH_SERVED_PTY=1/);
    for (const key of keys) assert(!output.includes(key + '='));
    assert(!output.includes('latch-secret-canary'));
  } finally {
    shell.kill();
    keys.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; });
  }
});

test('login header and notification text reject control characters', () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-peer-'));
  const notices: string[][] = [];
  const server = new LatchServer({ origin, port: 0, store: new Store(dir), terminal: new FakeTerminal(),
    uiDir: join(dir, 'missing'), notify: (...args) => { notices.push(args); return true; } });
  try {
    const peer = (address: string, login: string) => (server as any).peer({ socket: { remoteAddress: address }, headers: { 'tailscale-user-login': login } });
    assert.equal(peer('127.0.0.1', 'user+test@example.com'), '127.0.0.1 (user+test@example.com)');
    for (const value of ['a\nb', 'a\x1b[31m', 'a'.repeat(129)]) assert.equal(peer('127.0.0.1', value), '127.0.0.1');
    assert.equal(peer('100.1.2.3', 'user'), '100.1.2.3');
    (server as any).notify('at\ntach', 'id\x1b[31m', 'peer\r\n');
    assert.deepEqual(notices, [['attach', 'id[31m', 'peer', 'id[31m']]);
  } finally { void server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('UI CSP hashes the actual inline scripts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-csp-'));
  const script = '\nwindow.example = "hello";\n';
  writeFileSync(join(dir, 'index.html'), `<script>${script}</script><script src="/app.js"></script>`);
  const server = new LatchServer({ origin, port: 0, store: new Store(join(dir, 'store')), terminal: new FakeTerminal(), uiDir: dir });
  try {
    const addr = await server.listen(); assert(addr && typeof addr !== 'string');
    const response = await http(`http://127.0.0.1:${addr.port}`, 'GET', '/');
    const hash = createHash('sha256').update(script).digest('base64');
    const csp = String(response.headers['content-security-policy']);
    assert(csp.includes(`'sha256-${hash}'`));
    assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
  } finally { await server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('query credentials do not authenticate or pair', async () => fixture(async ctx => {
  const { token } = ctx.store.add();
  const ws = open(`${ctx.url}/?token=${token}&s=${'a'.repeat(43)}`);
  ws.on('error', () => {});
  const [, response] = await once(ws, 'unexpected-response');
  assert.equal((response as import('node:http').IncomingMessage).statusCode, 404);
  ws.terminate();
  assert.equal((await http(ctx.url, 'POST', `/pair?s=${'a'.repeat(43)}&token=${token}`, '{}')).status, 404);
}));

test('terminal output is never logged', async () => fixture(async ctx => {
  const logs: string[] = [];
  const stdout = process.stdout.write, stderr = process.stderr.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { logs.push(chunk.toString()); return true; }) as typeof stdout;
  process.stderr.write = ((chunk: string | Uint8Array) => { logs.push(chunk.toString()); return true; }) as typeof stderr;
  try {
    const { token } = ctx.store.add();
    const ws = await authenticated(ctx.url, token);
    const sid = await createSession(ws);
    ctx.terminal.data('PTY_OUTPUT_CANARY_72');
    const replay = next(ws);
    attach(ws, sid);
    await replay;
    assert(!logs.join('').includes('PTY_OUTPUT_CANARY_72'));
    ws.terminate();
  } finally { process.stdout.write = stdout; process.stderr.write = stderr; }
}));


test('undelivered pairing notification burns the window without creating a device', async () => fixture(async ctx => {
  const value = ctx.server.openPairing();
  const failure = await http(ctx.url, 'POST', '/pair', JSON.stringify(value));
  assert.equal(failure.status, 403);
  assert.deepEqual(JSON.parse(failure.body), { error: 'pairing failed' });
  assert.deepEqual(ctx.store.list(), []);
  const retry = await http(ctx.url, 'POST', '/pair', JSON.stringify(value));
  assert.equal(retry.body, failure.body);
  assert.equal(ctx.notices.length, 1);
  (ctx.server as any).opts.notify = () => true;
  const fresh = ctx.server.openPairing();
  const success = await http(ctx.url, 'POST', '/pair', JSON.stringify(fresh));
  assert.equal(success.status, 200);
  assert.equal(typeof JSON.parse(success.body).token, 'string');
}, false));

test('undelivered attach notification prevents replay and input', async () => fixture(async ctx => {
  const ws = await authenticated(ctx.url, ctx.store.add().token);
  const sid = await createSession(ws);
  ctx.terminal.data('private replay');
  (ctx.server as any).opts.notify = () => false;
  const frames: any[] = [];
  ws.on('message', data => frames.push(JSON.parse(data.toString())));
  const response = waitForFrame(ws, f => f.t === 'error');
  attach(ws, sid);
  assert.equal((await response).code, 'notification_failed');
  const denied = waitForFrame(ws, f => f.t === 'error');
  ws.send(JSON.stringify({ t: 'input', sid, data: 'eA==' }));
  assert.equal((await denied).code, 'no_session');
  assert(!frames.some(f => f.t === 'output'));
  assert.deepEqual(ctx.terminal.writes, []);
}));

test('all non-auth first frames close without terminal or notifications', async () => fixture(async ctx => {
  for (const frame of [{ t: 'hello' }, { t: 'list' }, { t: 'create' },
    { t: 'attach', sid: 'a'.repeat(32) }, { t: 'input', sid: 'a'.repeat(32), data: 'eA==' }]) {
    const ws = open(ctx.url);
    await once(ws, 'open');
    const closed = once(ws, 'close');
    ws.send(JSON.stringify(frame));
    await closed;
  }
  assert.deepEqual(ctx.terminal.writes, []);
  assert.deepEqual(ctx.notices, []);
}));

test('failed hello sends no session metadata and closes', async () => fixture(async ctx => {
  const ws = open(ctx.url);
  await once(ws, 'open');
  const frames: any[] = [];
  ws.on('message', data => frames.push(JSON.parse(data.toString())));
  const closed = once(ws, 'close');
  ws.send(JSON.stringify({ t: 'auth', token: ctx.store.add().token }));
  ws.send(JSON.stringify({ t: 'hello' }));
  await closed;
  assert.deepEqual(frames, []);
}, false));

test('failed create notification does not spawn', async () => fixture(async ctx => {
  const ws = await authenticated(ctx.url, ctx.store.add().token);
  let spawns = 0;
  (ctx.server as any).sessions.opts.spawn = () => { spawns++; return ctx.terminal; };
  (ctx.server as any).opts.notify = () => false;
  const response = waitForFrame(ws, f => f.t === 'error');
  ws.send(JSON.stringify({ t: 'create' }));
  assert.equal((await response).code, 'notification_failed');
  assert.equal(spawns, 0);
  assert.deepEqual((ctx.server as any).sessions.list(), []);
}));

test('session output, replay cursors and revoke remain isolated', async () => fixture(async ctx => {
  const terms = [new FakeTerminal(), new FakeTerminal()];
  let index = 0;
  (ctx.server as any).sessions.opts.spawn = () => terms[index++];
  const ws = await authenticated(ctx.url, ctx.store.add().token);
  const a = await createSession(ws), b = await createSession(ws);
  const observer = await authenticated(ctx.url, ctx.store.add().token);
  const observed: any[] = [];
  observer.on('message', data => observed.push(JSON.parse(data.toString())));
  terms[0].data('A-old'); terms[0].data('A-new'); terms[1].data('B-only');
  const output = waitForFrame(ws, f => f.t === 'output');
  ws.send(JSON.stringify({ t: 'attach', sid: a, lastSeq: 1 }));
  const frame = await output;
  assert.equal(frame.sid, a);
  assert.equal(frame.seq, 2);
  assert.equal(Buffer.from(frame.data, 'base64').toString(), 'A-new');
  const live = waitForFrame(ws, f => f.t === 'output');
  terms[1].data('B-live');
  terms[0].data('A-live');
  assert.equal(Buffer.from((await live).data, 'base64').toString(), 'A-live');
  const barrier = waitForFrame(observer, f => f.t === 'sessions');
  observer.send(JSON.stringify({ t: 'list' })); await barrier;
  assert(!observed.some(f => f.t === 'output'));
  const reader = await authenticated(ctx.url, ctx.store.add().token);
  const bReplay = waitForFrame(reader, f => f.t === 'output');
  reader.send(JSON.stringify({ t: 'attach', sid: b, lastSeq: 1 }));
  const bFrame = await bReplay;
  assert.equal(bFrame.sid, b);
  assert.equal(bFrame.seq, 2);
  assert.equal(Buffer.from(bFrame.data, 'base64').toString(), 'B-live');
  const closedReader = nodeOnce(reader, 'close', { signal: AbortSignal.timeout(1000) });
  const closedA = nodeOnce(ws, 'close', { signal: AbortSignal.timeout(1000) });
  const closedB = nodeOnce(observer, 'close', { signal: AbortSignal.timeout(1000) });
  assert(ctx.server.revoke('--all'));
  await Promise.all([closedA, closedB, closedReader]);
  assert(terms.every(term => term.killed === 0));
  for (const sid of [a, b]) {
    const replay: string[] = [];
    (ctx.server as any).sessions.replay(sid, undefined, (_seq: number, data: Buffer) => replay.push(data.toString()));
    assert.deepEqual(replay, []);
  }
  const fresh = await authenticated(ctx.url, ctx.store.add().token);
  const frames: any[] = [];
  fresh.on('message', data => frames.push(JSON.parse(data.toString())));
  attach(fresh, b);
  const listed = waitForFrame(fresh, f => f.t === 'sessions');
  fresh.send(JSON.stringify({ t: 'list' })); await listed;
  assert(!frames.some(f => f.t === 'output'));
  assert((ctx.server as any).sessions.list().every((s: any) => s.alive));
}));

test('operation budget is shared across sockets of one device', async () => fixture(async ctx => {
  const { token } = ctx.store.add();
  const a = await authenticated(ctx.url, token), b = await authenticated(ctx.url, token);
  const sid = await createSession(a);
  const renamed = waitForFrame(b, f => f.t === 'sessions');
  b.send(JSON.stringify({ t: 'rename', sid, name: 'fourth' })); await renamed;
  for (const name of ['third', 'fourth again']) {
    const result = waitForFrame(b, f => f.t === 'sessions');
    b.send(JSON.stringify({ t: 'rename', sid, name })); await result;
  }
  const refused = waitForFrame(a, f => f.t === 'error');
  a.send(JSON.stringify({ t: 'create' }));
  assert.equal((await refused).code, 'rate_limit');
  assert.equal((ctx.server as any).sessions.list().length, 1);
}));

test('twenty parallel creates never exceed eight sessions', async () => fixture(async ctx => {
  const clients: WebSocket[] = [];
  for (let i = 0; i < 20; i++) clients.push(await authenticated(ctx.url, ctx.store.add().token));
  const responses = clients.map(ws => {
    const response = waitForFrame(ws, f => f.t === 'sessions' || f.t === 'error');
    ws.send(JSON.stringify({ t: 'create' }));
    return response;
  });
  const frames = await Promise.all(responses);
  assert.equal(frames.filter(f => f.t === 'sessions').length, 8);
  assert(frames.filter(f => f.t === 'error').every(f => f.code === 'session_limit'));
  assert.equal((ctx.server as any).sessions.list().length, 8);
}));

test('tmux list returns an empty list and fixed error on command failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-tmux-'));
  const store = new Store(dir);
  const { token } = store.add();
  const server = new LatchServer({ origin, port: 0, store, notify: () => true,
    tmux: { binary: '/bin/tmux', execFile: (_file, _args, _options, cb) => {
      queueMicrotask(() => cb(new Error('secret-token'), ''));
      return {} as import('node:child_process').ChildProcess;
    } } });
  try {
    const address = await server.listen();
    assert(address && typeof address !== 'string');
    const ws = await authenticated(`http://127.0.0.1:${address.port}`, token);
    const frames: any[] = [];
    const finished = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error('Timed out')); }, 3000);
      const cleanup = () => { clearTimeout(timer); ws.off('message', onMessage); };
      const onMessage = (data: WebSocket.RawData) => {
        const frame = JSON.parse(data.toString());
        frames.push(frame);
        if (frame.code === 'no_tmux') { cleanup(); resolve(); }
      };
      ws.on('message', onMessage);
    });
    ws.send(JSON.stringify({ t: 'tmuxList' }));
    await finished;
    assert.deepEqual(frames, [{t:'tmuxSessions',names:[]},
      {t:'error',code:'no_tmux',msg:'tmux unavailable'}]);
    assert(!JSON.stringify(frames).includes('secret-token'));
  } finally { await server.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('expired per-device operation budgets are pruned', () => {
  const server = Object.create(LatchServer.prototype) as any;
  server.budgets = new Map();
  server.budgets.set('stale', [Number(process.hrtime.bigint() / 1_000_000n) - 10_001]);
  assert.equal(server.budget('current'), true);
  assert.equal(server.budgets.has('stale'), false);
});

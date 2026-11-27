import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connection, type ConnectDeps } from '../src/connect.js';
import { LatchServer } from '../src/server.js';
import { Store } from '../src/store.js';
import { bootTime, readState, writeState, type State } from '../src/state.js';
import { Tailscale } from '../src/tailscale.js';
import { undo } from '../src/stop.js';
import { controlRequest, controlServer, listenControl } from '../src/control.js';
import { askChoice, menuText } from '../src/menu.js';
import { DNS, entry, fakeTailscale } from './fake-tailscale.js';

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as { port: number };
  await new Promise(resolve => probe.close(resolve));
  return port;
}

function fixture(initial: Parameters<typeof fakeTailscale>[0] = {}) {
  const root = mkdtempSync(join(tmpdir(), 'latch-connect-'));
  const ui = join(root, 'ui'); mkdirSync(ui); writeFileSync(join(ui, 'index.html'), 'ok');
  const store = new Store(join(root, 'store'));
  const fake = fakeTailscale(initial);
  const lines: string[] = [];
  const awake: string[][] = [];
  const deps: ConnectDeps = {
    run: fake.run, interactive: async () => assert.fail('no password prompt expected'), store,
    tailscale: new Tailscale(fake.run, '/fake/tailscale', async () => {}), openApp: async () => {},
    print: line => lines.push(line), notify: () => true, warn: () => {},
    checkServe: async () => ({ matches: true }),
    createServer: options => new LatchServer({ ...options, awake: args => { awake.push(args);
      return Object.assign(new EventEmitter(), { kill: () => true }) as any; } }),
    lid: { pause: async () => {}, attempts: 2 },
  };
  return { deps, fake, lines, awake, ui, dir: store.dir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
const changes = (calls: string[]) => calls.filter(call => !call.endsWith('--json'));

test('connect starts Tailscale and publishes, and drop reverses it in order', async () => {
  const f = fixture({ backend: 'Stopped' });
  try {
    const port = await freePort();
    const connection = await Connection.start(f.deps, { port, httpsPort: 443, uiDir: f.ui });
    assert.equal(connection.origin, `https://${DNS}`);
    assert.deepEqual(changes(f.fake.world.calls), ['up', `serve --bg --https=443 http://127.0.0.1:${port}`]);
    assert.equal(connection.tailscaleWillStop, true);
    const report: string[] = [];
    assert.equal(await connection.drop(line => report.push(line)), true);
    assert.deepEqual(changes(f.fake.world.calls).slice(2), ['serve --https=443 off', 'down']);
    assert.equal(report.length, 2);
    assert.equal(readState(f.dir), undefined);
    assert.equal(await connection.closed, true);
  } finally { f.cleanup(); }
});

test('drop leaves Tailscale on when it was already on, and removes a hand-made Latch entry', async () => {
  const port = await freePort();
  const f = fixture({ serve: entry(port) });
  try {
    const connection = await Connection.start(f.deps, { port, httpsPort: 443, uiDir: f.ui });
    assert.deepEqual(changes(f.fake.world.calls), []);
    await connection.drop();
    assert.deepEqual(changes(f.fake.world.calls), ['serve --https=443 off']);
    assert.equal(f.fake.world.backend, 'Running');
  } finally { f.cleanup(); }
});

for (const [name, initial] of [
  ['someone else holds the Serve port', { backend: 'Stopped', serve: entry(3000) }],
  ['Funnel is on', { backend: 'Stopped', serve: { ...entry(), AllowFunnel: { [`${DNS}:443`]: true } } }],
  ['publishing fails', { backend: 'Stopped', serveFails: 'nope' }],
] as const) {
  test(`connect rolls back when ${name}`, async () => {
    const f = fixture(structuredClone(initial) as any);
    try {
      await assert.rejects(Connection.start(f.deps, { port: await freePort(), httpsPort: 443, uiDir: f.ui }));
      assert.equal(f.fake.world.backend, 'Stopped');
      assert(!f.fake.world.calls.includes('serve --https=443 off'), 'never removes an entry it did not make');
      assert.equal(readState(f.dir), undefined);
    } finally { f.cleanup(); }
  });
}

test('a busy local port fails before anything is published and keeps a hand-made entry', async () => {
  const blocker = createServer();
  await new Promise<void>(resolve => blocker.listen(0, '127.0.0.1', resolve));
  const { port } = blocker.address() as { port: number };
  const f = fixture({ serve: entry(port) });
  try {
    await assert.rejects(Connection.start(f.deps, { port, httpsPort: 443, uiDir: f.ui }), /already in use/);
    assert.deepEqual(changes(f.fake.world.calls), []);
  } finally { blocker.close(); f.cleanup(); }
});

test('keep holds the Mac awake with no phone connected until dropped', async () => {
  const f = fixture();
  try {
    const connection = await Connection.start(f.deps, { port: await freePort(), httpsPort: 443, uiDir: f.ui });
    assert.deepEqual(f.awake, []);
    connection.keepAwake();
    assert.deepEqual(f.awake, [['-is', '-w', String(process.pid)]]);
    await connection.drop();
    assert.equal(f.awake.length, 1);
  } finally { f.cleanup(); }
});

test('ownership of Tailscale survives a crash only within the same boot', async () => {
  for (const [age, expected] of [[0, true], [7200, false]] as const) {
    const f = fixture();
    try {
      writeState(f.dir, { v: 1, bootTime: bootTime() - age, port: 8787, httpsPort: 443,
        tailscaleOwned: true, servePublished: false, lidChanged: false });
      const connection = await Connection.start(f.deps, { port: await freePort(), httpsPort: 443, uiDir: f.ui });
      assert.equal(connection.tailscaleWillStop, expected);
      await connection.drop();
    } finally { f.cleanup(); }
  }
});

test('undo keeps going after a failure and remembers what is left', async () => {
  const f = fixture({ serve: entry(), offFails: true });
  const state: State = { v: 1, bootTime: bootTime(), port: 8787, httpsPort: 443,
    tailscaleOwned: true, servePublished: true, lidChanged: false };
  try {
    const ok = await undo(state, { dir: f.dir, run: f.fake.run, tailscale: f.deps.tailscale, report: line => f.lines.push(line) });
    assert.equal(ok, false);
    assert.equal(f.fake.world.backend, 'Stopped');
    assert.deepEqual(readState(f.dir), { ...state, tailscaleOwned: false });
  } finally { f.cleanup(); }
});

test('control stop streams progress, and a start daemon refuses it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-ctl-'));
  const store = new Store(dir);
  const path = join(dir, 'c.sock');
  const base = { store, status: () => ({ kind: 'connect' }), pair: async () => undefined, revoke: () => true };
  let server = controlServer({ ...base, stop: async (mode, report) => { report(`mode ${mode}`); return true; } });
  try {
    await listenControl(server, path);
    const reports: string[] = [];
    assert.deepEqual(await controlRequest(path, { command: 'stop', mode: 'drop' }, line => reports.push(line)), { done: true, ok: true });
    assert.deepEqual(reports, ['mode drop']);
    assert.equal((await controlRequest(path, { command: 'status' })).pid, process.pid);
    await assert.rejects(controlRequest(path, { command: 'stop', mode: 'later' }), /Invalid command/);
    await assert.rejects(controlRequest(path, { command: 'stop', mode: 'drop', x: 1 }), /Invalid command/);
    await new Promise(resolve => server.close(resolve));
    if (existsSync(path)) rmSync(path);
    server = controlServer(base);
    await listenControl(server, path);
    await assert.rejects(controlRequest(path, { command: 'stop', mode: 'drop' }), /latch start/);
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('the stop menu maps keys and ignores others', async () => {
  const keys = (presses: string[]) => {
    const input = new EventEmitter() as any;
    input.setRawMode = () => {}; input.pause = () => {};
    input.resume = () => { const key = presses.shift(); if (key !== undefined) queueMicrotask(() => input.emit('data', Buffer.from(key))); };
    return input;
  };
  const ask = (presses: string[], lidOn = false) => askChoice(keys(presses), () => {}, '', lidOn);
  assert.equal(await ask(['x', 'k']), 'keep');
  assert.equal(await ask(['L']), 'lid');
  assert.equal(await ask(['l', 'd'], true), 'drop');
  assert.equal(await ask(['\x03']), 'drop');
  assert.equal(await ask(['\x1b']), 'cancel');
  assert.match(menuText(true, false), /turn Tailscale off/);
  assert.doesNotMatch(menuText(false, true), /Tailscale|  l  /);
});

test('a drop during the password prompt leaves no state behind', async () => {
  const f = fixture();
  let finish!: (code: number) => void;
  f.deps.run = async (file, args, options) => file === '/usr/bin/pmset' ? { code: 0, stdout: ' SleepDisabled 0\n', stderr: '', timedOut: false }
    : file === '/bin/ps' ? { code: 0, stdout: 'started\n', stderr: '', timedOut: false } : f.fake.run(file, args, options);
  f.deps.interactive = () => new Promise<number>(resolve => { finish = resolve; });
  try {
    const connection = await Connection.start(f.deps, { port: await freePort(), httpsPort: 443, uiDir: f.ui });
    const enabling = connection.enableLid();
    while (!finish) await new Promise(resolve => setImmediate(resolve));
    assert.equal(await connection.drop(), true);
    finish(1);
    assert.equal(await enabling, 'failed');
    assert.equal(readState(f.dir), undefined);
  } finally { f.cleanup(); }
});

test('closed-lid mode cannot be started from a shell Latch is serving', async () => {
  const { stopCommand } = await import('../src/commands.js');
  const before = process.env.LATCH_SERVED_PTY;
  process.env.LATCH_SERVED_PTY = '1';
  try { await assert.rejects(stopCommand('/nonexistent', ['--keep', '--lid-closed']), /at the Mac itself/); }
  finally { if (before === undefined) delete process.env.LATCH_SERVED_PTY; else process.env.LATCH_SERVED_PTY = before; }
});

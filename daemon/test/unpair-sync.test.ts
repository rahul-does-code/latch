import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LatchServer } from '../src/server.js';
import { Store, type Device } from '../src/store.js';
import { checkServe, readServe } from '../src/serve.js';
import type { Terminal } from '../src/pty.js';

class Fake implements Terminal {
  pid = 42; writes: string[] = []; killed = 0;
  sizes: [number, number][] = [];
  data: (data: string) => void = () => {};
  exit: (event: { exitCode: number }) => void = () => {};
  write(data: string) { this.writes.push(data); }
  resize(cols: number, rows: number) { this.sizes.push([cols, rows]); }
  kill() { this.killed++; }
  onData(cb: (data: string) => void) { this.data = cb; }
  onExit(cb: (event: { exitCode: number }) => void) { this.exit = cb; }
}

class Socket extends EventEmitter {
  readyState = 1; bufferedAmount = 0; frames: any[] = []; closed = false;
  send(value: string, cb?: (error?: Error) => void) {
    this.frames.push(JSON.parse(value));
    cb?.();
  }
  close() { this.closed = true; this.readyState = 3; this.emit('close'); }
  terminate() { this.close(); }
  ping() {}
  frame(value: object) { this.emit('message', Buffer.from(JSON.stringify(value)), false); }
}

const origin = 'http://localhost:8787';
const flush = async (times = 8) => {
  for (let i = 0; i < times; i++) await new Promise<void>(resolve => setImmediate(resolve));
};

async function withServer(run: (ctx: {
  dir: string; store: Store; server: LatchServer; connect: () => Socket;
}) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'latch-unpair-'));
  const store = new Store(dir);
  const server = new LatchServer({
    origin, port: 0, store, terminal: new Fake(),
    notify: () => true,
  });
  const connect = () => {
    const ws = new Socket();
    (server as any).connect(ws, { socket: { remoteAddress: '127.0.0.1' }, headers: {} });
    return ws;
  };
  try { await run({ dir, store, server, connect }); }
  finally { await server.close(); rmSync(dir, { recursive: true, force: true }); }
}

async function authed(connect: () => Socket, token: string) {
  const ws = connect();
  ws.frame({ t: 'auth', token });
  ws.frame({ t: 'hello' });
  await flush();
  return ws;
}

test('unpair frame revokes the device, sends unpaired, and terminates only that device', async () => {
  await withServer(async ({ store, connect }) => {
    const a = store.add('A');
    const b = store.add('B');
    const a1 = await authed(connect, a.token);
    const a2 = await authed(connect, a.token);
    const other = await authed(connect, b.token);
    assert(a1.frames.some(f => f.t === 'ready'));
    a1.frame({ t: 'unpair' });
    await flush();
    assert(a1.frames.some(f => f.t === 'unpaired'));
    assert(a1.closed);
    assert(a2.closed);
    assert.equal(other.closed, false);
    assert.equal(store.list().find(d => d.id === a.device.id), undefined);
    assert(store.list().find(d => d.id === b.device.id));
    assert.equal(store.authenticate(a.token), undefined);
    assert(store.authenticate(b.token));
  });
});

test('syncStore drops a device removed from devices.json and leaves others', async () => {
  await withServer(async ({ store, server, connect }) => {
    const a = store.add('A');
    const b = store.add('B');
    const gone = await authed(connect, a.token);
    const kept = await authed(connect, b.token);
    assert.equal(store.revoke(a.device.id), true);
    server.syncStore();
    await flush();
    assert(gone.closed);
    assert.equal(kept.closed, false);
    assert(store.list().find(d => d.id === b.device.id));
  });
});

test('syncStore with an unreadable store drops all authenticated sockets', async () => {
  await withServer(async ({ store, server, connect }) => {
    const a = store.add('A');
    const b = store.add('B');
    const first = await authed(connect, a.token);
    const second = await authed(connect, b.token);
    writeFileSync(store.path, '{');
    server.syncStore();
    await flush();
    assert(first.closed);
    assert(second.closed);
  });
});

test('authenticate does not resurrect a device revoked between read and write', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-auth-race-'));
  class RacingStore extends Store {
    arm = false;
    private nested = false;
    private calls = 0;
    override list(): Device[] {
      const devices = super.list();
      if (!this.arm || this.nested) return devices;
      this.nested = true;
      try {
        this.calls++;
        if (this.calls === 2 && devices[0]) {
          this.revoke(devices[0].id);
          return super.list();
        }
        return devices;
      } finally { this.nested = false; }
    }
  }
  try {
    const store = new RacingStore(dir);
    const { token, device } = store.add();
    const rows = store.list();
    rows[0].lastSeen = new Date(Date.now() - 120_000).toISOString();
    store.save(rows);
    store.arm = true;
    assert.equal(store.authenticate(token), undefined);
    store.arm = false;
    assert.equal(store.list().find(d => d.id === device.id), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const serveOrigin = 'https://mac.example.ts.net';
const serveStatus = { Self: { DNSName: 'mac.example.ts.net.' } };
const serveFixture = () => ({ Web: { 'mac.example.ts.net:443': {
  Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } },
} }, TCP: { '443': { HTTPS: true } } });

test('AllowFunnel truthy fails checkServe and is detected; false map is ok only if the rest matches', async () => {
  const ok = serveFixture();
  assert.equal(checkServe(serveStatus, ok, serveOrigin, 8787), true);
  for (const value of [true, 1, 'yes', { 'h:443': true }, null, [], { host: 'yes' }]) {
    assert.equal(checkServe(serveStatus, { ...ok, AllowFunnel: value }, serveOrigin, 8787), false);
  }
  assert.equal(checkServe(serveStatus, { ...ok, AllowFunnel: { 'h:443': false } }, serveOrigin, 8787), true);
  const wrongProxy = { ...ok, AllowFunnel: { 'h:443': false },
    Web: { 'mac.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:9999' } } } } };
  assert.equal(checkServe(serveStatus, wrongProxy, serveOrigin, 8787), false);

  const dir = mkdtempSync(join(tmpdir(), 'latch-funnel-'));
  const bin = join(dir, 'tailscale');
  try {
    const script = (serve: unknown) =>
      `#!/bin/sh\nif [ "$1" = status ]; then\n  echo '${JSON.stringify(serveStatus)}'\nelse\n  echo '${JSON.stringify(serve)}'\nfi\n`;
    writeFileSync(bin, script({ ...ok, AllowFunnel: true }), { mode: 0o700 });
    assert.deepEqual(await readServe(serveOrigin, 8787, [bin]),
      { verified: true, matches: false, funnel: true });
    writeFileSync(bin, script({ ...ok, AllowFunnel: { 'h:443': true } }));
    chmodSync(bin, 0o700);
    assert.deepEqual(await readServe(serveOrigin, 8787, [bin]),
      { verified: true, matches: false, funnel: true });
    writeFileSync(bin, script({ ...ok, AllowFunnel: { 'h:443': false } }));
    chmodSync(bin, 0o700);
    assert.deepEqual(await readServe(serveOrigin, 8787, [bin]),
      { verified: true, matches: true, funnel: false });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

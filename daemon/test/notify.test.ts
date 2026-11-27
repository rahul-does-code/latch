import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, openSync } from 'node:fs';
import { createNotifier } from '../src/notify.js';
import { AdminTerminal } from '../src/terminal-write.js';

test('notifier fails closed when osascript is absent or exits unsuccessfully', async () => {
  for (const osascriptPath of ['/definitely/missing/latch-osascript', '/usr/bin/false']) {
    assert.equal(await createNotifier(undefined, { platform: 'darwin', osascriptPath })('pair', 'id', 'peer'), false);
  }
});

test('notifier reports a failed TTY write and recognizes a successful channel', async () => {
  const fd = openSync('/dev/null', 'r');
  try {
    assert.equal(await createNotifier(fd, { platform: 'linux' })('attach', 'id', 'peer'), false);
  } finally { closeSync(fd); }
  const writable = openSync('/dev/null', 'w');
  try {
    assert.equal(await createNotifier(writable, { platform: 'darwin', osascriptPath: '/usr/bin/false' })('attach', 'id', 'peer'), true);
    assert.equal(await createNotifier(undefined, { platform: 'darwin', osascriptPath: '/usr/bin/true' })('attach', 'id', 'peer'), true);
  } finally { closeSync(writable); }
});


test('slow notification does not block revocation', async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { LatchServer } = await import('../src/server.js');
  const { Store } = await import('../src/store.js');
  const dir = mkdtempSync(join(tmpdir(), 'latch-notify-'));
  const script = join(dir, 'osascript');
  writeFileSync(script, '#!/bin/sh\nsleep 2\n', { mode: 0o700 });
  const store = new Store(dir); store.add();
  const notify = createNotifier(undefined, { platform: 'darwin', osascriptPath: script });
  const server = new LatchServer({ origin: 'https://mac.example.ts.net', port: 0, store, notify });
  try {
    const pending = notify('attach', 'id', 'peer');
    await new Promise(resolve => setTimeout(resolve, 50));
    const start = performance.now();
    assert(server.revoke('--all'));
    assert(performance.now() - start < 1000);
    await pending;
  } finally { await server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('banners are limited per device, count suppressed notices, and do not cache failure', async () => {
  let clock = 0;
  const lines: string[] = [];
  let fail = false;
  const terminal = new AdminTerminal(1, ((_fd: number, _data: Buffer, _offset: number, length: number, _pos: unknown, cb: (e: null, n: number) => void) => cb(null, length)) as any);
  const notify = createNotifier(terminal, { platform: 'darwin', clock: () => clock, banner: async line => { lines.push(line); return !fail; } });
  for (let i = 0; i < 20; i++) assert.equal(await notify('attach', 'a', 'peer', 'a'), true);
  assert.equal(lines.length, 1);
  assert.equal(await notify('attach', 'b', 'peer', 'b'), true);
  assert.equal(lines.length, 2);
  clock = 2100;
  assert.equal(await notify('create', 'Shell', 'peer', 'device-id'), true);
  assert.equal(lines.at(-1), 'Latch create: Shell (device device-id) from peer');
  lines.pop();
  clock = 2000;
  assert.equal(await notify('attach', 'a', 'peer', 'a'), true);
  assert.match(lines[2], /\+19 more/);
  fail = true;
  assert.equal(await notify('attach', 'c', 'peer', 'c'), true);
  fail = false;
  assert.equal(await notify('attach', 'c', 'peer', 'c'), true);
  assert.equal(lines.length, 5);
  const withoutTTY = createNotifier(undefined, { platform: 'darwin', clock: () => clock, banner: async () => false });
  assert.equal(await withoutTTY('attach', 'd', 'peer'), false);
  assert.equal(await withoutTTY('attach', 'd', 'peer'), false);
});

test('quiet notifications announce pairing, a returning phone and deliberate actions only', async () => {
  let now = 0;
  let level: 'quiet' | 'all' | 'off' = 'quiet';
  let fail = false;
  const shown: string[] = [];
  const notify = createNotifier(undefined, { platform: 'darwin', level: () => level, wall: () => now,
    clock: () => now, banner: async line => { shown.push(line.split(':')[0].slice(6)); return !fail; } });
  const send = async (event: string, device = 'd') => { now += 3000; shown.length = 0; return [await notify(event, 'x', 'peer', device), shown.length] as const; };
  assert.deepEqual(await send('pair'), [true, 1]);
  assert.deepEqual(await send('attach', 'e'), [true, 1]);
  for (const event of ['attach', 'session-attach', 'create', 'close', 'rename', 'import']) assert.deepEqual(await send(event, 'e'), [true, 0], event);
  for (const event of ['open-file', 'keep-awake', 'disconnect', 'unpair']) assert.deepEqual(await send(event, 'e'), [true, 1], event);
  // Activity keeps the phone present; half an hour of silence makes it news again.
  now += 29 * 60_000; assert.deepEqual(await send('attach', 'e'), [true, 0]);
  now += 29 * 60_000; assert.deepEqual(await send('session-attach', 'e'), [true, 0]);
  now += 31 * 60_000; assert.deepEqual(await send('attach', 'e'), [true, 1]);
  // A failed banner is not remembered.
  fail = true; assert.deepEqual(await send('attach', 'f'), [false, 1]);
  fail = false; assert.deepEqual(await send('attach', 'f'), [true, 1]);
  level = 'off';
  assert.deepEqual(await send('open-file', 'g'), [true, 0]);
  assert.deepEqual(await send('attach', 'g'), [true, 0]);
  assert.deepEqual(await send('pair', 'g'), [true, 1]);
  level = 'all';
  assert.deepEqual(await send('session-attach', 'g'), [true, 1]);
});

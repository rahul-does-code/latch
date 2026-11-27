import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AdminTerminal } from '../src/terminal-write.js';
import { createNotifier } from '../src/notify.js';
import type { write } from 'node:fs';

test('blocked terminal write times out without blocking the event loop', async () => {
  const terminal = new AdminTerminal(1, (() => {}) as unknown as typeof write);
  let ticked = false;
  setTimeout(() => { ticked = true; }, 10);
  const start = Date.now();
  assert.equal(await terminal.send('test'), false);
  assert(ticked);
  assert(Date.now() - start < 1600);
});

test('closed terminal permits subsequent osascript notification', async () => {
  const terminal = new AdminTerminal(1, ((_fd: number, _buffer: Buffer, _offset: number, _length: number, _position: unknown, cb: Function) => {
    queueMicrotask(() => cb(Object.assign(new Error('closed'), { code: 'EIO' }), 0));
  }) as typeof write);
  const notify = createNotifier(terminal, { platform: 'darwin', osascriptPath: '/usr/bin/true' });
  // The notification that discovers the dead terminal fails closed: a banner must not rescue a failed required write.
  assert.equal(await notify('event', 'id', 'peer'), false);
  assert.equal(terminal.gone, true);
  // Later notifications fall back to osascript only.
  assert.equal(await notify('event', 'id', 'peer'), true);
});

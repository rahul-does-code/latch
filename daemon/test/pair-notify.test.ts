import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNotifier } from '../src/notify.js';
import { AdminTerminal } from '../src/terminal-write.js';
import type { write } from 'node:fs';

for (const code of ['EAGAIN', 'EIO', 'EBADF', 'ENXIO']) {
  test(`notification fails on ${code}; only a gone terminal permits later banner fallback`, async () => {
    let calls = 0;
    const writer = ((_fd: number, _buffer: Buffer, _offset: number, _length: number, _position: number | null, callback: (error: NodeJS.ErrnoException | null, count: number, buffer: Buffer) => void) => {
      calls++;
      callback(Object.assign(new Error(code), { code }), 0, Buffer.alloc(0));
    }) as typeof write;
    const terminal = new AdminTerminal(1, writer);
    const notify = createNotifier(terminal, { platform: 'darwin', osascriptPath: '/usr/bin/true' });
    assert.equal(await notify('pair', 'id', 'peer'), false);
    const gone = code !== 'EAGAIN';
    assert.equal(terminal.gone, gone);
    assert.equal(await notify('pair', 'id', 'peer'), gone);
    if (gone) assert.equal(calls, 1);
    else assert(calls >= 2);
  });
}

test('a timed out terminal write cannot be rescued by a banner', async () => {
  const terminal = new AdminTerminal(1, (() => {}) as unknown as typeof write);
  const notify = createNotifier(terminal, { platform: 'darwin', osascriptPath: '/usr/bin/true' });
  assert.equal(await notify('pair', 'id', 'peer'), false);
  assert.equal(terminal.gone, false);
});

import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { AdminTerminal } from '../src/terminal-write.js';
import { displayPairing, TOO_SMALL } from '../src/pairing-display.js';

test('pairing frame stays contiguous across partial writes and queued output', async () => {
  let output = ''; let queued = false; let terminal: AdminTerminal;
  const writer = ((_fd: number, data: Buffer, offset: number, length: number, _pos: unknown, cb: (e: null, n: number) => void) => {
    const count = Math.min(7, length); output += data.subarray(offset, offset + count).toString();
    if (!queued) { queued = true; void terminal.send('notice\n'); }
    setImmediate(() => cb(null, count));
  }) as any;
  terminal = new AdminTerminal(1, writer);
  let end = () => {};
  assert.equal(await displayPairing(terminal, 'https://example.com', { columns: 200, rows: 100 }, cb => { end = cb; return { secret: 'a'.repeat(43), code: '123456' }; }, () => {}), true);
  end(); await terminal.send('done');
  assert.equal((output.match(/\x1b\[\?1049h/g) ?? []).length, 1);
  assert(output.indexOf('notice') > output.indexOf('Scan the QR code'));
  assert(output.includes('\x1b[2J\x1b[H\x1b[?1049l'));
});

test('small terminal does not open a pairing window', async () => {
  let output = ''; let opened = false;
  const writer = ((_fd: number, data: Buffer, offset: number, length: number, _pos: unknown, cb: (e: null, n: number) => void) => { output += data.subarray(offset, offset + length).toString(); cb(null, length); }) as any;
  assert.equal(await displayPairing(new AdminTerminal(1, writer), 'https://example.com', { columns: 10, rows: 10 }, () => { opened = true; return { secret: '', code: '' }; }, () => {}), false);
  assert.equal(opened, false); assert.equal(output, `${TOO_SMALL}\n`);
});

test('a new window closes and erases the previous frame before drawing its own', async () => {
  let output = ''; let end: (() => void) | undefined; let opens = 0;
  const writer = ((_fd: number, data: Buffer, offset: number, length: number, _pos: unknown, cb: (e: null, n: number) => void) => { output += data.subarray(offset, offset + length).toString(); setImmediate(() => cb(null, length)); }) as any;
  const terminal = new AdminTerminal(1, writer);
  const open = (cb: () => void) => { end?.(); end = cb; opens++; return { secret: 'a'.repeat(43), code: '123456' }; };
  await Promise.all([displayPairing(terminal, 'https://example.com', { columns: 200, rows: 100 }, open, () => {}), displayPairing(terminal, 'https://example.com', { columns: 200, rows: 100 }, open, () => {})]);
  assert.equal(opens, 2);
  const frames = output.split('\x1b[?1049h');
  assert.equal(frames.length, 3);
  assert(frames[1].includes('\x1b[?1049l'));
  assert.equal((frames[1].match(/Pairing code:/g) ?? []).length, 1);
  assert.equal((frames[2].match(/Pairing code:/g) ?? []).length, 1);
});

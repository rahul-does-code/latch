import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearStaleControlSocket } from '../src/control-socket.js';

test('control socket rejects live servers and removes stale sockets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-control-')), path = join(dir, 'control.sock');
  const server = createServer(socket => { socket.resume(); });
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path, resolve));
    await assert.rejects(clearStaleControlSocket(path), /already running/);
    // Save the socket inode: Node normally unlinks its path on close.
    const saved = join(dir, 'saved');
    const { linkSync } = await import('node:fs');
    linkSync(path, saved);
    await new Promise<void>(resolve => server.close(() => resolve()));
    const { renameSync } = await import('node:fs');
    renameSync(saved, path);
    await clearStaleControlSocket(path);
    assert.throws(() => lstatSync(path), { code: 'ENOENT' });
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('control socket refuses regular files and symlinks without deleting them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-control-')), path = join(dir, 'control.sock');
  try {
    writeFileSync(path, 'keep');
    await assert.rejects(clearStaleControlSocket(path), /Unsafe/);
    assert.ok(lstatSync(path).isFile());
    rmSync(path); symlinkSync('missing', path);
    await assert.rejects(clearStaleControlSocket(path), /Unsafe/);
    assert.ok(lstatSync(path).isSymbolicLink());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


test('live control status includes the daemon pid in the error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-control-pid-')), path = join(dir, 'control.sock');
  const server = createServer(socket => socket.once('data', () => socket.end('{"pid":12345}\n')));
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path, resolve));
    await assert.rejects(clearStaleControlSocket(path), /already running.*pid 12345/);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); }
});

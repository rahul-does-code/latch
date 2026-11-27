import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

for (const kind of ['corrupt', 'symlink', 'wrong-mode'] as const) {
  test(`up refuses ${kind} device store without printing credentials`, { skip: process.getuid?.() === 0 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'latch-up-'));
    const path = join(dir, 'devices.json');
    try {
      if (kind === 'symlink') {
        const target = join(dir, 'target');
        writeFileSync(target, '[]', { mode: 0o600 });
        symlinkSync(target, path);
      } else {
        writeFileSync(path, kind === 'corrupt' ? '{' : '[]', { mode: 0o600 });
        if (kind === 'wrong-mode') chmodSync(path, 0o644);
      }
      const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'up', '--origin', 'https://mac.example.ts.net', '--pair'], {
        cwd: process.cwd(), env: { ...process.env, LATCH_HOME: dir }, encoding: 'utf8', timeout: 5000,
      });
      assert.notEqual(result.status, 0);
      assert.doesNotMatch(result.stdout + result.stderr, /Pairing code:|#s=|[A-Za-z0-9_-]{43}/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

test('offline device management validates and updates the store', { skip: process.getuid?.() === 0 }, async () => {
  const { Store } = await import('../src/store.js');
  const dir = mkdtempSync(join(tmpdir(), 'latch-offline-'));
  const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    cwd: process.cwd(), env: { ...process.env, LATCH_HOME: dir }, encoding: 'utf8', timeout: 5000,
  });
  try {
    const store = new Store(dir);
    const first = store.add('first').device, second = store.add('second').device;
    assert.equal(run('revoke', first.id).status, 0);
    assert.deepEqual(store.list().map(d => d.id), [second.id]);
    assert.notEqual(run('revoke', first.id).status, 0);
    assert.match(run('devices').stdout, /second/);
    const all = run('revoke', '--all');
    assert.equal(all.status, 0);
    assert.match(all.stdout, /control socket unreachable.*removed from disk/i);
    assert.deepEqual(store.list(), []);
    writeFileSync(store.path, '{');
    assert.notEqual(run('revoke', '--all').status, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

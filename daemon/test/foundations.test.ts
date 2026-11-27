import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureSpawnHelper } from '../src/pty.js';
import { LatchServer } from '../src/server.js';
import { Store } from '../src/store.js';
import { systemRun } from '../src/system.js';

test('a spawn helper without the execute bit is repaired once', () => {
  const root = mkdtempSync(join(tmpdir(), 'latch-helper-'));
  try {
    const dir = join(root, 'prebuilds', `darwin-${process.arch}`);
    mkdirSync(dir, { recursive: true });
    const helper = join(dir, 'spawn-helper');
    writeFileSync(helper, 'x'); chmodSync(helper, 0o644);
    assert.deepEqual(ensureSpawnHelper(root), [helper]);
    assert.equal(statSync(helper).mode & 0o777, 0o744);
    assert.deepEqual(ensureSpawnHelper(root), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const [origin, accepted, refused] of [
  ['http://localhost', ['localhost', '127.0.0.1'], ['evil.example']],
  ['http://127.0.0.1', ['127.0.0.1'], ['localhost', 'evil.example']],
] as const) {
  test(`loopback origin ${origin} checks the Host header`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'latch-host-'));
    const ui = join(dir, 'ui'); mkdirSync(ui); writeFileSync(join(ui, 'index.html'), 'ok');
    const server = new LatchServer({ origin: `${origin}:8787`, port: 0, store: new Store(join(dir, 'store')), uiDir: ui });
    try {
      const address = await server.listen(); assert(address && typeof address !== 'string');
      const status = (host: string) => new Promise<number>((resolve, reject) => request({ host: '127.0.0.1',
        port: address.port, headers: { host: `${host}:${address.port}` } }, res => { res.resume(); resolve(res.statusCode!); })
        .on('error', reject).end());
      for (const host of accepted) assert.equal(await status(host), 200, host);
      for (const host of refused) assert.equal(await status(host), 404, host);
    } finally { await server.close(); rmSync(dir, { recursive: true, force: true }); }
  });
}

test('the command runner reports exit codes and timeouts', async () => {
  assert.equal((await systemRun('/bin/sh', ['-c', 'exit 3'])).code, 3);
  const slow = await systemRun('/bin/sleep', ['5'], { timeoutMs: 50 });
  assert.equal(slow.timedOut, true);
});

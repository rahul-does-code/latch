import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canSpawnShell, doctor, formatChecks, type DoctorDeps } from '../src/doctor.js';
import { Tailscale } from '../src/tailscale.js';
import { entry, fakeTailscale } from './fake-tailscale.js';

function deps(overrides: Partial<DoctorDeps> = {}, initial: Parameters<typeof fakeTailscale>[0] = {}) {
  const root = mkdtempSync(join(tmpdir(), 'latch-doctor-'));
  writeFileSync(join(root, 'index.html'), 'ok');
  const dir = join(root, 'store'); mkdirSync(dir, { mode: 0o700 });
  const fake = fakeTailscale(initial);
  return { root, fake, value: { platform: 'darwin', uid: 501, nodeVersion: '24.0.0', env: { PATH: '' }, isTTY: true,
    home: root, dir, run: fake.run, tailscale: new Tailscale(fake.run, '/fake'), uiDir: root, daemonRunning: true,
    port: 8787, httpsPort: 443, canSpawn: async () => true, ...overrides } as DoctorDeps };
}
const level = (checks: { id: string; level: string }[], id: string) => checks.find(c => c.id === id)?.level;

test('a healthy Mac passes, and nothing is changed', async () => {
  const d = deps();
  try {
    const checks = await doctor(d.value);
    assert(!checks.some(check => check.level === 'fail'), formatChecks(checks));
    assert(d.fake.world.calls.every(call => call.endsWith('--json') || call === '-g'));
    assert.match(formatChecks(checks), /Ready/);
  } finally { rmSync(d.root, { recursive: true, force: true }); }
});

test('each problem is reported with a fix', async () => {
  const d = deps({ platform: 'linux', nodeVersion: '20.1.0', uid: 0, canSpawn: async () => false, uiDir: undefined, isTTY: false },
    { serve: entry(3000) });
  try {
    const checks = await doctor(d.value);
    for (const id of ['macos', 'node', 'user', 'shell', 'app', 'serve']) assert.equal(level(checks, id), 'fail', id);
    assert.equal(level(checks, 'terminal'), 'warn');
    assert.match(formatChecks(checks), /Fix: /);
  } finally { rmSync(d.root, { recursive: true, force: true }); }
});

test('missing Tailscale and signed-out Tailscale fail', async () => {
  const none = deps({ tailscale: undefined });
  const out = deps({}, { backend: 'NeedsLogin' });
  try {
    assert.equal(level(await doctor(none.value), 'tailscale'), 'fail');
    assert.equal(level(await doctor(out.value), 'tailscale'), 'fail');
  } finally { for (const d of [none, out]) rmSync(d.root, { recursive: true, force: true }); }
});

test('the real shell check works here', { skip: process.platform !== 'darwin' }, async () => {
  assert.equal(await canSpawnShell(), true);
});

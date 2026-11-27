import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adminTerminalAllowed, checkServe, openUpPairing, readServe, serveCommand, SERVE_WARNING, watchServe } from '../src/serve.js';

const origin = 'https://mac.example.ts.net';
const status = { Self: { DNSName: 'mac.example.ts.net.' } };
const fixture = () => ({ Web: { 'mac.example.ts.net:443': {
  Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } },
} }, TCP: { '443': { HTTPS: true } } });

test('serve checks the exact HTTPS proxy and rejects funnel and extra handlers', () => {
  assert.equal(checkServe(status, fixture(), origin, 8787), true);
  const extra = fixture();
  (extra.Web['mac.example.ts.net:443'].Handlers as Record<string, unknown>)['/x'] = {};
  assert.equal(checkServe(status, extra, origin, 8787), false);
  for (const proxy of ['http://127.0.0.1:8788', 'http://localhost:8787']) {
    const bad = fixture();
    bad.Web['mac.example.ts.net:443'].Handlers['/'].Proxy = proxy;
    assert.equal(checkServe(status, bad, origin, 8787), false);
  }
  const funnel = fixture();
  Object.assign(funnel.Web['mac.example.ts.net:443'].Handlers['/'], { Funnel: true });
  assert.equal(checkServe(status, funnel, origin, 8787), false);
  for (const value of [{ 'mac.example.ts.net:443': true }, { host: 'yes' }, null, [], { host: { nested: true } }])
    assert.equal(checkServe(status, { ...fixture(), AllowFunnel: value }, origin, 8787), false);
  assert.equal(checkServe(status, { ...fixture(), AllowFunnel: { host: false } }, origin, 8787), true);
  assert.equal(checkServe({ Self: { DNSName: 'other.ts.net.' } }, fixture(), origin, 8787), false);
  assert.equal(serveCommand(8787), 'tailscale serve --bg --https=443 http://127.0.0.1:8787');
});

for (const change of ['proxy', 'funnel'] as const) {
  test(`serve recheck closes phone sockets once on ${change} change`, async () => {
    let tick!: () => void;
    let cancelled = 0;
    const timer = { unref() {} } as NodeJS.Timeout;
    const current = fixture();
    const closed: boolean[] = [], warnings: string[] = [];
    const stop = watchServe(async () => ({ matches: checkServe(status, current, origin, 8787) }),
      withdrawn => closed.push(withdrawn), warning => warnings.push(warning),
      (fn, ms) => { assert.equal(ms, 30_000); tick = fn; return timer; },
      value => { assert.equal(value, timer); cancelled++; });
    const flush = () => new Promise<void>(resolve => setImmediate(resolve));
    tick(); await flush();
    assert.deepEqual(closed, []);
    if (change === 'proxy') current.Web['mac.example.ts.net:443'].Handlers['/'].Proxy = 'http://127.0.0.1:9999';
    else Object.assign(current, { Funnel: true });
    tick(); tick(); await flush();
    assert.deepEqual(closed, [true]);
    assert.deepEqual(warnings, [SERVE_WARNING]);
    assert.equal(cancelled, 0);
    tick(); await flush();
    assert.equal(closed.length, 1);
    if (change === 'proxy') current.Web['mac.example.ts.net:443'].Handlers['/'].Proxy = 'http://127.0.0.1:8787';
    else delete (current as any).Funnel;
    tick(); await flush();
    Object.assign(current, { Funnel: true });
    tick(); await flush();
    assert.deepEqual(closed, [true, false, true]);
    stop();
  });
}

test('up never opens an admin terminal for piped output or served and multiplexer environments', () => {
  for (const [tty, env] of [[false, {}], [true, { LATCH_SERVED_PTY: '1' }],
    [true, { TMUX: '1' }], [true, { STY: '1' }]] as const) {
    let secret = '';
    openUpPairing(true, tty, env, () => true, () => { secret = 'Pairing code: 123456 #s=secret'; });
    assert.equal(secret, '');
  }
  assert.equal(adminTerminalAllowed(true, {}), true);
});

test('serve executes an absolute binary and distinguishes missing, invalid, and Funnel', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-serve-'));
  const bin = join(dir, 'tailscale');
  try {
    assert.deepEqual(await readServe(origin, 8787, [bin]), { verified: false, matches: false, funnel: false });
    const script = (serve: unknown) => `#!/bin/sh\nif [ "$1" = status ]; then\n  echo '${JSON.stringify(status)}'\nelse\n  echo '${JSON.stringify(serve)}'\nfi\n`;
    writeFileSync(bin, script(fixture())); chmodSync(bin, 0o700);
    assert.deepEqual(await readServe(origin, 8787, [bin]), { verified: true, matches: true, funnel: false });
    writeFileSync(bin, script({ ...fixture(), Funnel: true }));
    assert.deepEqual(await readServe(origin, 8787, [bin]), { verified: true, matches: false, funnel: true });
    writeFileSync(bin, script({ ...fixture(), AllowFunnel: { 'mac.example.ts.net:443': true } }));
    assert.deepEqual(await readServe(origin, 8787, [bin]), { verified: true, matches: false, funnel: true });
    writeFileSync(bin, '#!/bin/sh\necho invalid\n');
    assert.equal((await readServe(origin, 8787, [bin])).verified, false);
    writeFileSync(bin, '#!/missing/interpreter\n');
    assert.equal((await readServe(origin, 8787, [bin])).verified, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('serve supplies TERM and LANG to the macOS Tailscale CLI', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-serve-env-'));
  const bin = join(dir, 'tailscale');
  try {
    writeFileSync(bin, `#!/bin/sh\nif [ -z "$TERM" ] || [ -z "$LANG" ]; then\n  echo 'The Tailscale GUI failed to start' >&2\n  exit 1\nfi\nif [ "$1" = status ]; then\n  echo '${JSON.stringify(status)}'\nelse\n  echo '${JSON.stringify(fixture())}'\nfi\n`, { mode: 0o700 });
    assert.deepEqual(await readServe(origin, 8787, [bin]), { verified: true, matches: true, funnel: false });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

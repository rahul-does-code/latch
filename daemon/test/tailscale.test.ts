import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { argv, LatchError, originFor, planServe, Tailscale } from '../src/tailscale.js';
import { bootTime, clearState, readState, sameBoot, writeState, type State } from '../src/state.js';
import { DNS, entry, fakeTailscale } from './fake-tailscale.js';

const make = (fake: ReturnType<typeof fakeTailscale>) => new Tailscale(fake.run, '/fake/tailscale', async () => {});

test('no argv can enable Funnel or reset Serve', () => {
  const all = [argv.status(), argv.serveStatus(), argv.serveOn(443, 8787), argv.serveOff(443), argv.up(), argv.down()];
  assert(!all.flat().some(item => /funnel|reset|--yes|accept-risk/i.test(item)));
});

test('the origin omits the default HTTPS port', () => {
  assert.equal(originFor(DNS, 443), `https://${DNS}`);
  assert.equal(originFor(DNS, 8443), `https://${DNS}:8443`);
});

test('Serve planning tells apart absent, ours, conflict and Funnel', () => {
  assert.equal(planServe({}, DNS, 443, 8787).kind, 'absent');
  assert.equal(planServe(entry(), DNS, 443, 8787).kind, 'ours');
  assert.equal(planServe(entry(), DNS, 8443, 8787).kind, 'absent');
  assert.equal(planServe(entry(3000), DNS, 443, 8787).kind, 'conflict');
  const extra: any = entry(); extra.Web[`${DNS}:443`].Handlers['/x'] = { Proxy: 'http://127.0.0.1:1' };
  assert.equal(planServe(extra, DNS, 443, 8787).kind, 'conflict');
  assert.equal(planServe({ TCP: { 443: { TCPForward: '127.0.0.1:1' } } }, DNS, 443, 8787).kind, 'conflict');
  assert.equal(planServe({ Foreground: { a: entry(3000) } }, DNS, 443, 8787).kind, 'conflict');
  assert.equal(planServe({ ...entry(), AllowFunnel: { [`${DNS}:443`]: true } }, DNS, 443, 8787).kind, 'funnel');
});

test('a stopped Tailscale is started and recorded before the change', async () => {
  const fake = fakeTailscale({ backend: 'Stopped' });
  const order: string[] = [];
  const result = await make(fake).ensureRunning(() => order.push(`intent:${fake.world.backend}`), async () => {});
  assert.equal(result.turnedOn, true);
  assert.deepEqual(order, ['intent:Stopped']);
  assert(fake.world.calls.includes('up'));
});

test('a running Tailscale is left alone', async () => {
  const fake = fakeTailscale();
  const result = await make(fake).ensureRunning(() => assert.fail('no change expected'), async () => {});
  assert.equal(result.turnedOn, false);
  assert(!fake.world.calls.includes('up'));
});

for (const backend of ['NeedsLogin', 'NeedsMachineAuth', 'Wedged']) {
  test(`${backend} gives guidance without changing anything`, async () => {
    const fake = fakeTailscale({ backend });
    await assert.rejects(make(fake).ensureRunning(() => assert.fail(), async () => {}),
      (error: unknown) => error instanceof LatchError && !!error.fix);
    assert(!fake.world.calls.includes('up'));
  });
}

test('Serve failures explain what to do', async () => {
  const link = make(fakeTailscale({ serveFails: 'Serve is not enabled: https://login.tailscale.com/f/serve?node=x' }));
  await assert.rejects(link.serveOn(DNS, 443, 8787), (e: any) => e.fix.includes('https://login.tailscale.com/f/serve'));
  const denied = make(fakeTailscale({ serveFails: 'Access denied: serve config denied' }));
  await assert.rejects(denied.serveOn(DNS, 443, 8787), (e: any) => e.fix.includes('--operator'));
});

test('only an exact Latch entry is removed', async () => {
  const ours = fakeTailscale({ serve: entry() });
  assert.equal(await make(ours).serveOff(DNS, 443, 8787), 'removed');
  const other = fakeTailscale({ serve: entry(3000) });
  assert.equal(await make(other).serveOff(DNS, 443, 8787), 'kept');
  assert(!other.world.calls.some(call => call.endsWith('off')));
  assert.equal(await make(fakeTailscale()).serveOff(DNS, 443, 8787), 'absent');
  await assert.rejects(make(fakeTailscale({ serve: entry(), offFails: true })).serveOff(DNS, 443, 8787), LatchError);
});

test('state round-trips privately and rejects tampering', () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-state-'));
  const state: State = { v: 1, bootTime: bootTime(), port: 8787, httpsPort: 443,
    tailscaleOwned: true, servePublished: true, lidChanged: false };
  try {
    assert.equal(readState(dir), undefined);
    writeState(dir, state); assert.deepEqual(readState(dir), state);
    assert.equal(sameBoot(state), true);
    assert.equal(sameBoot({ ...state, bootTime: state.bootTime - 3600 }), false);
    chmodSync(join(dir, 'state.json'), 0o644); assert.equal(readState(dir), 'corrupt');
    clearState(dir);
    writeFileSync(join(dir, 'state.json'), '{"v":1}', { mode: 0o600 }); assert.equal(readState(dir), 'corrupt');
    clearState(dir);
    symlinkSync('/etc/hosts', join(dir, 'state.json')); assert.equal(readState(dir), 'corrupt');
    clearState(dir); clearState(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

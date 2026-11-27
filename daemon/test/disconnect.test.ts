import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { LatchServer } from '../src/server.js';
import { Store } from '../src/store.js';
import { validateClientFrame } from '../src/protocol.js';

async function phone(options: { allowed?: boolean; notify?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'latch-stop-'));
  const store = new Store(dir); const { token } = store.add();
  const chosen: string[] = [], notices: string[] = [], frames: any[] = [];
  const server = new LatchServer({ origin: 'http://127.0.0.1:8787', port: 0, store, warn: () => {},
    notify: event => { notices.push(event); return event === 'attach' || options.notify !== false; },
    ...(options.allowed === false ? {} : { onDisconnect: (mode: string) => { chosen.push(mode); },
      disconnectInfo: () => ({ tailscaleWillStop: true, lid: false }) }) });
  const address = await server.listen(); assert(address && typeof address !== 'string');
  // The loopback origin is matched against the configured value; the Host must carry the real port.
  const ws = new WebSocket(`ws://127.0.0.1:${address.port}`, { origin: 'http://127.0.0.1:8787' });
  ws.on('message', data => frames.push(JSON.parse(data.toString())));
  await once(ws, 'open');
  const until = async (check: () => boolean) => { for (let i = 0; i < 200 && !check(); i++) await new Promise(r => setTimeout(r, 10)); assert(check(), JSON.stringify(frames)); };
  ws.send(JSON.stringify({ t: 'auth', token })); ws.send(JSON.stringify({ t: 'hello' }));
  await until(() => frames.some(f => f.t === 'ready'));
  return { server, ws, frames, chosen, notices, until,
    async close() { ws.terminate(); await server.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('disconnect frames accept only the two modes', () => {
  assert(validateClientFrame({ t: 'disconnect', mode: 'keep' }));
  assert(validateClientFrame({ t: 'disconnect', mode: 'drop' }));
  for (const bad of [{ t: 'disconnect' }, { t: 'disconnect', mode: 'lid' }, { t: 'disconnect', mode: 'drop', x: 1 }]) assert(!validateClientFrame(bad));
});

test('ready describes what disconnecting will do', async () => {
  const p = await phone();
  try { assert.deepEqual(p.frames[0], { t: 'ready', canDisconnect: true, tailscaleWillStop: true, lid: false }); }
  finally { await p.close(); }
});

test('keep notifies, tells the phone and closes only after the Mac accepted', async () => {
  const p = await phone();
  try {
    p.ws.send(JSON.stringify({ t: 'disconnect', mode: 'keep' }));
    await p.until(() => p.frames.some(f => f.t === 'closing' && f.mode === 'keep'));
    assert.deepEqual(p.chosen, ['keep']);
    assert(p.notices.includes('keep-awake'));
  } finally { await p.close(); }
});

test('keep is refused when the Mac cannot be notified, but drop is not', async () => {
  const p = await phone({ notify: false });
  try {
    p.ws.send(JSON.stringify({ t: 'disconnect', mode: 'keep' }));
    await p.until(() => p.frames.some(f => f.code === 'notification_failed'));
    assert.deepEqual(p.chosen, []);
    p.ws.send(JSON.stringify({ t: 'disconnect', mode: 'drop' }));
    await p.until(() => p.chosen.length === 1);
    assert.deepEqual(p.chosen, ['drop']);
    await p.server.announceClosing('drop');
    await p.until(() => p.frames.some(f => f.t === 'closing' && f.mode === 'drop'));
  } finally { await p.close(); }
});

test('a daemon started by hand cannot be stopped from a phone', async () => {
  const p = await phone({ allowed: false });
  try {
    assert.deepEqual(p.frames[0], { t: 'ready' });
    p.ws.send(JSON.stringify({ t: 'disconnect', mode: 'drop' }));
    await p.until(() => p.frames.some(f => f.code === 'unsupported'));
  } finally { await p.close(); }
});

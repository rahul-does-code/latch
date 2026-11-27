import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, closeSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync,
  truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { openCommand, settingsCommand } from '../src/commands.js';
import { readSettings } from '../src/settings.js';
import { controlRequest, controlServer, listenControl } from '../src/control.js';
import { FileOffers, openShareFile } from '../src/file-offers.js';
import { MAX_FILE, OFFER_MS } from '../src/protocol.js';
import { loginShellSpec, type SpawnSpec, type Terminal } from '../src/pty.js';
import { LatchServer } from '../src/server.js';
import { shellHook } from '../src/shell-hook.js';
import { Store } from '../src/store.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

function homeFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'latch-show-')));
  const home = join(root, 'home'); mkdirSync(home);
  const put = (name: string, data: string | Buffer = 'hello', dir = home) => {
    const path = join(dir, name); writeFileSync(path, data); return path;
  };
  return { root, home, put, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
const check = (path: string, home: string) => {
  const file = openShareFile(path, home);
  closeSync(file.fd);
  return file;
};

test('files are classified by content, and HTML and SVG are only ever text', () => {
  const f = homeFixture();
  try {
    for (const [name, data, kind, mime] of [
      ['a.png', PNG, 'image', 'image/png'],
      ['a.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), 'image', 'image/jpeg'],
      ['a.gif', Buffer.from('GIF89a\0\0'), 'image', 'image/gif'],
      ['a.webp', Buffer.from('RIFF\0\0\0\0WEBPVP8 '), 'image', 'image/webp'],
      ['a.heic', Buffer.from('\0\0\0\x18ftypheic\0\0\0\0'), 'image', 'image/heic'],
      ['a.pdf', '%PDF-1.7\n', 'pdf', 'application/pdf'],
      ['page.html', '<script>alert(1)</script>', 'text', 'text/plain'],
      ['icon.svg', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 'text', 'text/plain'],
      ['fake.png', '<html></html>', 'text', 'text/plain'],
      ['empty.txt', '', 'text', 'text/plain'],
    ] as const) {
      const file = check(f.put(name, data), f.home);
      assert.deepEqual([file.name, file.kind, file.mime], [name, kind, mime], name);
    }
    assert.throws(() => check(f.put('blob.bin', Buffer.from([1, 0, 2, 3])), f.home), /images, PDFs and text/);
  } finally { f.cleanup(); }
});

test('only real files inside the home folder are accepted, after resolving symlinks', () => {
  const f = homeFixture();
  try {
    const outside = f.put('secret.txt', 'secret', f.root);
    assert.throws(() => check(outside, f.home), /outside your home folder/);
    assert.throws(() => check(join(f.home, '..', 'secret.txt'), f.home), /outside your home folder/);
    symlinkSync(outside, join(f.home, 'link.txt'));
    assert.throws(() => check(join(f.home, 'link.txt'), f.home), /outside your home folder/);
    symlinkSync(f.root, join(f.home, 'up'));
    assert.throws(() => check(join(f.home, 'up', 'secret.txt'), f.home), /outside your home folder/);
    mkdirSync(join(f.root, 'home-other'));
    assert.throws(() => check(f.put('x.txt', 'x', join(f.root, 'home-other')), f.home), /outside your home folder/);
    symlinkSync(f.put('inside.txt'), join(f.home, 'alias'));
    assert.equal(check(join(f.home, 'alias'), f.home).name, 'inside.txt');
    assert.throws(() => check(f.home, f.home), /outside your home folder|Only regular files/);
    mkdirSync(join(f.home, 'folder'));
    assert.throws(() => check(join(f.home, 'folder'), f.home), /Only regular files/);
    execFileSync('/usr/bin/mkfifo', [join(f.home, 'pipe')]);
    assert.throws(() => check(join(f.home, 'pipe'), f.home), /Only regular files/);
    assert.throws(() => check(join(f.home, 'missing'), f.home), /No such file/);
    assert.throws(() => check('relative.txt', f.home), /full path/);
    const locked = f.put('locked.txt'); chmodSync(locked, 0);
    assert.throws(() => check(locked, f.home), /could not read/);
  } finally { f.cleanup(); }
});

test('files over 25 MB are refused', () => {
  const f = homeFixture();
  try {
    const path = f.put('big.txt', '');
    writeFileSync(path, Buffer.alloc(MAX_FILE, 'a'));
    assert.equal(check(path, f.home).size, MAX_FILE);
    truncateSync(path, MAX_FILE + 1);
    assert.throws(() => check(path, f.home), /25 MB/);
  } finally { f.cleanup(); }
});

test('an offer is bound to one device, works once, and expires after two minutes', () => {
  const f = homeFixture();
  try {
    let now = 0n;
    const offers = new FileOffers(() => now);
    const share = () => openShareFile(f.put('a.txt'), f.home);
    const id = offers.add('one', share(), OFFER_MS);
    assert.match(id, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(offers.take(id, 'two'), undefined);
    assert.equal(offers.take('x'.repeat(43), 'one'), undefined);
    const taken = offers.take(id, 'one')!; closeSync(taken.fd);
    assert.equal(offers.take(id, 'one'), undefined);
    const late = offers.add('one', share(), OFFER_MS);
    now = BigInt(OFFER_MS) * 1_000_000n;
    assert.equal(offers.take(late, 'one'), undefined);
    const many = Array.from({ length: 9 }, () => offers.add('one', share(), OFFER_MS));
    assert.equal(offers.take(many[0], 'one'), undefined, 'the oldest is dropped');
    assert.equal(offers.size, 8);
    offers.drop(device => device === 'one');
    assert.equal(offers.size, 0);
    const forever = offers.add('one', share());
    now += 10n ** 18n;
    assert.deepEqual(offers.pending('one').map(([id]) => id), [forever]);
    assert.deepEqual(offers.pending('two'), []);
    closeSync(offers.take(forever, 'one')!.fd);
    const stale = offers.add('one', share(), 1000);
    now += 1_000_000_000n;
    assert.deepEqual(offers.pending('one'), [], 'an expired link is not offered again');
    assert.equal(offers.take(stale, 'one'), undefined);
  } finally { f.cleanup(); }
});

class Fake implements Terminal {
  pid = undefined; writes: string[] = [];
  write(data: string) { this.writes.push(data); }
  resize() {} kill() {} onData() {} onExit() {}
}
const ORIGIN = 'http://localhost:8787';

async function serverFixture() {
  const f = homeFixture();
  const store = new Store(join(f.root, 'store'));
  const specs: SpawnSpec[] = [];
  const notices: string[] = [];
  const state = { now: 0n, deliver: true };
  const server = new LatchServer({ origin: ORIGIN, port: 0, store, home: f.home, clock: () => state.now,
    notify: (event, id) => { notices.push(`${event}: ${id}`); return state.deliver; }, warn: () => {},
    spawnTerminal: spec => { specs.push(spec); return new Fake(); },
    awake: () => ({ kill: () => true, on() {} }) as any });
  const address = await server.listen() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;
  const sockets: WebSocket[] = [];
  async function phone(known?: ReturnType<Store['add']>) {
    const { token, device } = known ?? store.add();
    const ws = new WebSocket(base.replace('http', 'ws'), { origin: ORIGIN });
    sockets.push(ws);
    const frames: any[] = [];
    ws.on('message', data => frames.push(JSON.parse(data.toString())));
    await once(ws, 'open');
    const next = async (type: string) => {
      for (let i = 0; i < 300; i++) {
        const at = frames.findIndex(frame => frame.t === type);
        if (at >= 0) return frames.splice(at, 1)[0];
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error(`No ${type} frame`);
    };
    const send = (message: object) => ws.send(JSON.stringify(message));
    send({ t: 'auth', token }); send({ t: 'hello' });
    await next('ready');
    const download = (id: string, headers: Record<string, string> = {}, method = 'POST') =>
      fetch(`${base}/file/${id}`, { method, headers: { Origin: ORIGIN, Authorization: `Bearer ${token}`, ...headers } });
    return { ws, token, device, frames, next, send, download,
      async leave() { ws.close(); await once(ws, 'close'); await new Promise(resolve => setTimeout(resolve, 50)); } };
  }
  return { ...f, dir: store.dir, store, server, specs, notices, state, phone, base,
    async close() { for (const ws of sockets) ws.terminate(); await server.close(); f.cleanup(); } };
}

test('a shown file reaches the phone and downloads exactly once', async () => {
  const s = await serverFixture();
  try {
    const phone = await s.phone();
    const path = s.put('report.html', '<h1>hi</h1>');
    assert.deepEqual(await s.server.openFile(path), { name: 'report.html', connected: true, minutes: 2 });
    const message = await phone.next('file');
    assert.deepEqual({ ...message, id: '' }, { t: 'file', id: '', name: 'report.html', size: 11, kind: 'text', mime: 'text/plain' });
    assert.ok(!JSON.stringify(message).includes(s.home), 'the Mac path is not sent');
    assert.ok(s.notices.includes('open-file: report.html'));
    const response = await phone.download(message.id);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/octet-stream');
    assert.equal(response.headers.get('content-disposition'), 'attachment');
    assert.equal(response.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(await response.text(), '<h1>hi</h1>');
    assert.equal((await phone.download(message.id)).status, 404);
  } finally { await s.close(); }
});

test('only the chosen paired phone, from the app origin, can download; refusals do not use up the link', async () => {
  const s = await serverFixture();
  try {
    const other = await s.phone();
    const phone = await s.phone();
    await s.server.openFile(s.put('a.txt', 'mine'));
    const { id } = await phone.next('file');
    assert.equal((await phone.download(id, { Authorization: '' })).status, 403);
    assert.equal((await phone.download(id, { Authorization: `Bearer ${'A'.repeat(43)}` })).status, 403);
    assert.equal((await phone.download(id, { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await phone.download(id, {}, 'GET')).status, 404);
    assert.equal((await fetch(`${s.base}/file/${id}?token=${phone.token}`, { method: 'POST', headers: { Origin: ORIGIN } })).status, 404);
    assert.equal((await other.download(id)).status, 404);
    assert.equal(await (await phone.download(id)).text(), 'mine');
    assert.equal(other.frames.some(frame => frame.t === 'file'), false);
  } finally { await s.close(); }
});

test('links die after two minutes, on revoke, and when Serve is withdrawn', async () => {
  const s = await serverFixture();
  try {
    const phone = await s.phone();
    const path = s.put('a.txt');
    const offer = async () => { await s.server.openFile(path); return (await phone.next('file')).id as string; };
    const late = await offer();
    s.state.now += BigInt(OFFER_MS) * 1_000_000n;
    assert.equal((await phone.download(late)).status, 404);
    const withdrawn = await offer();
    s.server.setPhoneWithdrawn(true);
    assert.equal((await phone.download(withdrawn)).status, 403);
    await assert.rejects(s.server.openFile(path), /cannot reach/);
    s.server.setPhoneWithdrawn(false);
    assert.equal((await phone.download(withdrawn)).status, 404);
    const again = await s.phone();
    await s.server.openFile(path);
    const { id } = await again.next('file');
    s.server.revoke(again.device.id);
    assert.equal((await again.download(id)).status, 403);
  } finally { await s.close(); }
});

test('the file served is the one that was checked, even if the path changes afterwards', async () => {
  const s = await serverFixture();
  try {
    const phone = await s.phone();
    const path = s.put('a.txt', 'checked');
    await s.server.openFile(path);
    const { id } = await phone.next('file');
    renameSync(path, `${path}.old`);
    symlinkSync(s.put('secret', 'outside', s.root), path);
    assert.equal(await (await phone.download(id)).text(), 'checked');
  } finally { await s.close(); }
});

test('showing needs a connected phone and a delivered notification', async () => {
  const s = await serverFixture();
  try {
    const path = s.put('a.txt');
    await assert.rejects(s.server.openFile(path), /No phone is connected/);
    const phone = await s.phone();
    s.state.deliver = false;
    await assert.rejects(s.server.openFile(path), /notification/);
    assert.equal(phone.frames.some(frame => frame.t === 'file'), false);
  } finally { await s.close(); }
});

test('the phone that last typed in the asking tab gets the file; other tabs use the last-used phone', async () => {
  const s = await serverFixture();
  try {
    const first = await s.phone();
    const second = await s.phone();
    first.send({ t: 'create' });
    const sid = (await first.next('sessions')).sessions[0].id;
    assert.equal(s.specs[0].env.LATCH_SESSION, sid);
    const type = async (who: typeof first) => {
      who.send({ t: 'attach', sid });
      who.send({ t: 'input', sid, data: Buffer.from('x').toString('base64') });
      who.send({ t: 'list' }); await who.next('sessions');
    };
    await type(second);
    await type(first);
    // The other phone is used more recently, in another tab.
    second.send({ t: 'create' });
    const other = (await second.next('sessions')).sessions.at(-1).id;
    second.send({ t: 'attach', sid: other });
    second.send({ t: 'input', sid: other, data: Buffer.from('y').toString('base64') });
    second.send({ t: 'list' }); await second.next('sessions');
    const path = s.put('a.txt');
    await s.server.openFile(path, sid);
    await first.next('file');
    // A tmux tab has no session id, and an unknown one is treated the same.
    for (const session of [undefined, 'f'.repeat(32)]) {
      await s.server.openFile(path, session);
      await second.next('file');
    }
    // The tab's own phone has gone: fall back to the last-used phone.
    first.ws.close(); await once(first.ws, 'close'); await new Promise(resolve => setTimeout(resolve, 50));
    await s.server.openFile(path, sid);
    await second.next('file');
  } finally { await s.close(); }
});

test('a phone that missed a file gets it when it reconnects, once, and only while the link lasts', async () => {
  const s = await serverFixture();
  try {
    const first = await s.phone();
    await first.leave();
    const path = s.put('a.txt', 'later');
    assert.deepEqual(await s.server.openFile(path), { name: 'a.txt', connected: false, minutes: 2 });
    const back = await s.phone(first);
    const { id } = await back.next('file');
    await back.leave();
    // Still unused, so it is offered again.
    const again = await s.phone(first);
    assert.equal((await again.next('file')).id, id);
    assert.equal(await (await again.download(id)).text(), 'later');
    await again.leave();
    const used = await s.phone(first);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(used.frames.some(frame => frame.t === 'file'), false);
    await used.leave();
    await s.server.openFile(path);
    s.state.now += BigInt(OFFER_MS) * 1_000_000n;
    const late = await s.phone(first);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(late.frames.some(frame => frame.t === 'file'), false);
    // Only the newest unused file waits for a phone.
    await late.leave();
    await s.server.openFile(s.put('old.txt'));
    await s.server.openFile(s.put('new.txt'));
    const newest = await s.phone(first);
    assert.equal((await newest.next('file')).name, 'new.txt');
    assert.equal(newest.frames.some(frame => frame.t === 'file'), false);
    await newest.leave();
    s.server.revoke(first.device.id);
    await assert.rejects(s.server.openFile(path), /No phone is connected/);
  } finally { await s.close(); }
});

test('the link time follows latch settings, including unlimited', async () => {
  const s = await serverFixture();
  try {
    const phone = await s.phone();
    const path = s.put('a.txt', 'x');
    const lines: string[] = [];
    settingsCommand(s.dir, ['link-time', '10'], line => lines.push(line));
    assert.equal((await s.server.openFile(path)).minutes, 10);
    const first = (await phone.next('file')).id;
    s.state.now += 599n * 1_000_000_000n;
    assert.equal((await phone.download(first)).status, 200);
    settingsCommand(s.dir, ['link-time', 'unlimited'], () => {});
    assert.equal((await s.server.openFile(path)).minutes, 'unlimited');
    const forever = (await phone.next('file')).id;
    s.state.now += 10n ** 18n;
    assert.equal((await phone.download(forever)).status, 200);
    assert.equal((await phone.download(forever)).status, 404, 'still works only once');
  } finally { await s.close(); }
});

test('settings are validated, private, and fall back to safe defaults', () => {
  const f = homeFixture();
  try {
    const dir = join(f.root, 'store'); new Store(dir);
    assert.deepEqual(readSettings(dir), { linkMinutes: 2, notifications: 'quiet' });
    const lines: string[] = [];
    const set = (...args: string[]) => settingsCommand(dir, args, line => lines.push(line));
    set('link-time', '30'); set('notifications', 'off');
    assert.deepEqual(readSettings(dir), { linkMinutes: 30, notifications: 'off' });
    assert.equal(statSync(join(dir, 'settings.json')).mode & 0o777, 0o600);
    lines.length = 0; set();
    assert.match(lines.join('\n'), /link-time +30 minutes/);
    assert.match(lines.join('\n'), /2 minutes is recommended/);
    for (const bad of [['link-time'], ['link-time', '0'], ['link-time', '1.5'], ['link-time', '-1'], ['link-time', '100000'],
      ['notifications', 'loud'], ['colour', 'red'], ['link-time', '2', 'x']]) assert.throws(() => set(...bad), /latch settings/);
    assert.deepEqual(readSettings(dir), { linkMinutes: 30, notifications: 'off' });
    for (const junk of ['{', '[]', '{"linkMinutes":"forever","notifications":5}']) {
      writeFileSync(join(dir, 'settings.json'), junk);
      assert.deepEqual(readSettings(dir), { linkMinutes: 2, notifications: 'quiet' });
    }
  } finally { f.cleanup(); }
});

test('shells carry their session id and nothing else new', () => {
  assert.equal(loginShellSpec().env.LATCH_SESSION, undefined);
  assert.equal(loginShellSpec('a'.repeat(32)).env.LATCH_SESSION, 'a'.repeat(32));
});

test('the control socket accepts only well-formed show commands', async () => {
  const f = homeFixture();
  const path = join(f.root, 'control.sock');
  const calls: unknown[][] = [];
  const server = controlServer({ store: new Store(join(f.root, 'store')), status: () => ({}), revoke: () => false,
    pair: async () => undefined,
    open: async (file, session) => { calls.push([file, session]); if (file === '/no') throw new Error('nope'); return { name: 'a', connected: true, minutes: 2 }; } });
  try {
    await listenControl(server, path);
    assert.deepEqual(await controlRequest(path, { command: 'open', path: '/a' }), { ok: true, name: 'a', connected: true, minutes: 2 });
    await controlRequest(path, { command: 'open', path: '/b', session: 'a'.repeat(32) });
    await assert.rejects(controlRequest(path, { command: 'open', path: '/no' }), /nope/);
    for (const bad of [{ command: 'open' }, { command: 'open', path: 5 }, { command: 'open', path: '' },
      { command: 'open', path: '/a', session: 'x' }, { command: 'open', path: '/a', device: 'x' }]) {
      await assert.rejects(controlRequest(path, bad), /Invalid command/);
    }
    assert.deepEqual(calls.slice(0, 2), [['/a', undefined], ['/b', 'a'.repeat(32)]]);

    // The CLI resolves the path and passes along the tab that asked.
    calls.length = 0;
    const lines: string[] = [];
    await openCommand(f.root, ['--', 'file.txt'], { LATCH_SESSION: 'b'.repeat(32) }, line => lines.push(line));
    assert.deepEqual(calls, [[join(process.cwd(), 'file.txt'), 'b'.repeat(32)]]);
    assert.match(lines[0], /Sent a to your phone.*once.*2 minutes/);
    await openCommand(f.root, ['/c'], { LATCH_SESSION: 'junk' }, () => {});
    assert.deepEqual(calls[1], ['/c', undefined]);
    await assert.rejects(openCommand(f.root, [], {}, () => {}), /Usage/);
    await assert.rejects(openCommand(f.root, ['a', 'b'], {}, () => {}), /Usage/);
    await assert.rejects(openCommand(join(f.root, 'none'), ['a'], {}, () => {}), /not running/);
  } finally { server.close(); f.cleanup(); }
});

test('the shell hook reroutes open only for one file, only in a Latch shell outside tmux', () => {
  const f = homeFixture();
  try {
    const bin = join(f.root, 'bin'); mkdirSync(bin);
    f.put('latch', '#!/bin/sh\necho "latch $*"\n', bin); chmodSync(join(bin, 'latch'), 0o755);
    f.put('a file.txt'); mkdirSync(join(f.home, 'dir'));
    const hook = f.put('hook.zsh', shellHook(), f.root);
    // `command open` finds this stand-in, so the test never opens anything.
    f.put('open', '#!/bin/sh\necho "open $*"\n', bin); chmodSync(join(bin, 'open'), 0o755);
    const run = (env: Record<string, string>, script: string) => execFileSync('/bin/zsh', ['-f', '-c', `source ${hook}; ${script}`],
      { cwd: f.home, encoding: 'utf8', env: { PATH: `${bin}:/bin`, ...env } }).trim();
    const inside = { LATCH_SESSION: 'a'.repeat(32) };
    assert.equal(run(inside, "open 'a file.txt'"), 'latch open -- a file.txt');
    assert.equal(run(inside, 'open dir'), 'open dir');
    assert.equal(run(inside, 'open https://example.com'), 'open https://example.com');
    assert.equal(run(inside, "open -a Preview 'a file.txt'"), 'open -a Preview a file.txt');
    assert.equal(run(inside, "open 'a file.txt' dir"), 'open a file.txt dir');
    assert.equal(run({}, "open 'a file.txt'"), 'open a file.txt');
    assert.equal(run({ ...inside, TMUX: '/tmp/x,1,0' }, "open 'a file.txt'"), 'open a file.txt');
    assert.ok(readFileSync(hook, 'utf8').includes('eval "$(latch shell-hook)"'));
  } finally { f.cleanup(); }
});

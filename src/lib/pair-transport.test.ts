import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePairingSecret } from "./pair.ts";
import { reconnectDelay, socketUrl, encodeInputChunks } from "./transport.ts";

test("pairing accepts only the exact fragment and rejects query secrets", () => {
  const secret = "a".repeat(43);
  assert.equal(parsePairingSecret(`#s=${secret}`, "?demo=1"), secret);
  assert.equal(parsePairingSecret(`#s=${secret}`, "?s=bad"), null);
  assert.equal(parsePairingSecret(`#s=${secret}&x=1`, ""), null);
  assert.equal(parsePairingSecret(`#s=${"a".repeat(42)}!`, ""), null);
});

test("reconnect backoff is jittered and capped", () => {
  assert.equal(reconnectDelay(0, () => 0), 250);
  assert.equal(reconnectDelay(1, () => 1), 1000);
  assert.equal(reconnectDelay(100, () => 1), 30000);
});

test("socket URL stays on the secure origin except local development", () => {
  assert.equal(socketUrl({ protocol: "https:", host: "mac.ts.net", hostname: "mac.ts.net" }), "wss://mac.ts.net/");
  assert.equal(socketUrl({ protocol: "http:", host: "localhost:3000", hostname: "localhost" }), "ws://localhost:3000/");
  assert.throws(() => socketUrl({ protocol: "http:", host: "100.1.2.3", hostname: "100.1.2.3" }));
});

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { consumePairingSecret } from "./pair.ts";
import { Transport, pairDevice } from "./transport.ts";

test("blocking fragment handoff strips immediately and is consumed, rejecting query secrets", () => {
  const secret = "z".repeat(43);
  const html = readFileSync("index.html", "utf8");
  assert.match(html, /<head>\s*<script>/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  const calls: unknown[][] = [];
  const win = { location: { hash: `#s=${secret}`, search: "?demo=1", pathname: "/" },
    history: { replaceState: (...args: unknown[]) => calls.push(args) }, __latchPair: undefined as string | undefined };
  runInNewContext(script, { window: win, URLSearchParams });
  assert.deepEqual(calls, [[null, "", "/?demo=1"]]);
  win.location.hash = "";
  assert.equal(consumePairingSecret(win as unknown as Window), secret);
  assert.equal(win.__latchPair, undefined);
  win.location.hash = `#s=${secret}`;
  win.location.search = "?s=bad";
  runInNewContext(script, { window: win, URLSearchParams });
  assert.equal(win.__latchPair, undefined);
  assert.equal(consumePairingSecret(win as unknown as Window), null);
  assert.deepEqual(calls.at(-1), [null, "", "/"]);
});

test("v2 transport attaches each known session once and resumes its own cursor", () => {
  const original = { WebSocket: globalThis.WebSocket, window: globalThis.window,
    setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const timers: { fn: () => void; delay: number }[] = [];
  class Socket {
    static OPEN = 1;
    static sockets: Socket[] = [];
    readyState = 1;
    sent: string[] = [];
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    onclose?: (event: { code: number }) => void;
    onerror?: () => void;
    url: string;
    constructor(url: string) { this.url = url; Socket.sockets.push(this); }
    send(value: string) { this.sent.push(value); }
    close() { this.readyState = 3; }
    receive(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
    frames() { return this.sent.map(value => JSON.parse(value)); }
  }
  const one = "a".repeat(32), two = "b".repeat(32), forged = "c".repeat(32);
  const info = (id: string) => ({ id, name: "Shell", kind: "native", createdAt: "", alive: true, cols: 80, rows: 24 });
  try {
    Object.assign(globalThis, { WebSocket: Socket, window: { location: { protocol: "https:", host: "example.test", hostname: "example.test", search: "" } },
      setTimeout: (fn: () => void, delay: number) => { const timer = { fn, delay }; timers.push(timer); return timer; }, clearTimeout: () => {} });
    const messages: unknown[] = [], statuses: string[] = [];
    const client = new Transport("secret-token", message => messages.push(message), status => statuses.push(status));
    client.start();
    const first = Socket.sockets[0];
    first.onopen?.(); first.onopen?.();
    assert.deepEqual(first.frames(), [{ t: "auth", token: "secret-token" }, { t: "hello" }]);
    assert.equal(first.url, "wss://example.test/");
    first.receive({ t: "ready" });
    assert.deepEqual(first.frames()[2], { t: "list" });
    first.receive({ t: "sessions", sessions: [info(one), info(two)] });
    first.receive({ t: "sessions", sessions: [info(one), info(two)] });
    assert.equal(first.frames().filter(frame => frame.t === "attach").length, 2);
    first.receive({ t: "output", sid: one, seq: 4, data: "YQ==" });
    first.receive({ t: "output", sid: two, seq: 9, data: "Yg==" });
    const count = messages.length;
    first.receive({ t: "output", sid: forged, seq: 100, data: "Yw==" });
    first.receive({ t: "exit", sid: forged, code: 0 });
    assert.equal(messages.length, count);
    client.send({ t: "rename", sid: one, name: "New" });
    client.send({ t: "close", sid: two });
    assert.deepEqual(first.frames().slice(-2), [{ t: "rename", sid: one, name: "New" }, { t: "close", sid: two }]);
    first.onclose?.({ code: 1006 });
    timers.at(-1)!.fn();
    const second = Socket.sockets[1]; second.onopen?.(); second.receive({ t: "ready" });
    second.receive({ t: "sessions", sessions: [info(one), info(two)] });
    second.receive({ t: "sessions", sessions: [info(one), info(two)] });
    assert.deepEqual(second.frames().filter(frame => frame.t === "attach"), [
      { t: "attach", sid: one, lastSeq: 4 }, { t: "attach", sid: two, lastSeq: 9 }]);
    second.receive({ t: "sessions", sessions: Array.from({ length: 8 }, (_, i) => info(i.toString(16).repeat(32))) });
    const before = second.sent.length;
    client.send({ t: "create" }); client.send({ t: "import", tmux: "work" });
    assert.equal(second.sent.length, before);
    second.receive({ t: "error", code: "no_tmux", msg: "secret raw stderr" });
    assert.deepEqual(messages.at(-1), { t: "error", code: "no_tmux", msg: "tmux is unavailable." });
    second.onclose?.({ code: 1008 });
    assert.equal(statuses.at(-1), "disconnected");
    timers.at(-1)!.fn();
    const third = Socket.sockets[2]; third.onopen?.();
    third.receive({ t: "error", code: "revoked" });
    assert.equal(statuses.at(-1), "revoked");
  } finally { Object.assign(globalThis, original); }
});

test("large unicode pastes are split into bounded, independently decodable frames", () => {
  const input = "a".repeat(32767) + "😀".repeat(12000);
  const chunks = encodeInputChunks(input).map(value => Buffer.from(value, "base64"));
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => chunk.length <= 32768));
  assert.equal(chunks.map(chunk => chunk.toString("utf8")).join(""), input);
});

test("initial attach burst is bounded, later tabs attach promptly, dead tabs stay detached, and delayed resize is sent", () => {
  const original = { WebSocket: globalThis.WebSocket, window: globalThis.window, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const timers: { fn: () => void; delay: number }[] = [];
  class Socket {
    static OPEN = 1; static instance: Socket; readyState = 1; sent: any[] = [];
    onopen?: () => void; onmessage?: (event: { data: string }) => void;
    constructor() { Socket.instance = this; }
    send(value: string) { this.sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; }
    receive(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
  }
  const info = (n: number, alive = true) => ({ id: n.toString(16).repeat(32), name: 'Shell', kind: 'native', createdAt: '', alive, cols: 80, rows: 24 });
  try {
    Object.assign(globalThis, { WebSocket: Socket, window: { location: { protocol: 'https:', host: 'x', hostname: 'x', search: '' } },
      setTimeout: (fn: () => void, delay: number) => { const timer = { fn, delay }; timers.push(timer); return timer; }, clearTimeout: () => {} });
    const client = new Transport('token', () => {}, () => {}); client.start();
    const ws = Socket.instance; ws.onopen?.(); ws.receive({ t: 'ready' });
    ws.receive({ t: 'sessions', sessions: [0, 1, 2, 3, 4].map(n => info(n)) });
    assert.equal(ws.sent.filter(f => f.t === 'attach').length, 4);
    client.send({ t: 'resize', sid: info(4).id, cols: 99, rows: 33 });
    ws.receive({ t: 'sessions', sessions: [0, 1, 2, 3, 4].map(n => info(n)).concat([info(5), info(6, false)]) });
    assert(ws.sent.some(f => f.t === 'attach' && f.sid === info(5).id));
    assert(!ws.sent.some(f => f.t === 'attach' && f.sid === info(6).id));
    const delayed = timers.find(t => t.delay === 10100)!; delayed.fn();
    assert.deepEqual(ws.sent.at(-1), { t: 'resize', sid: info(4).id, cols: 99, rows: 33 });
    client.stop();
  } finally { Object.assign(globalThis, original); }
});

test("terminal security and demo isolation remain wired into the UI", () => {
  const screen = readFileSync("src/components/latch/real-terminal-screen.tsx", "utf8");
  const app = readFileSync("src/components/latch/app.tsx", "utf8");
  const code = readFileSync("src/components/latch/code-screen.tsx", "utf8");
  assert.match(screen, /linkHandler:\s*\{\s*activate:\s*\(\)\s*=>\s*\{\s*\}/);
  assert.doesNotMatch(screen, /addon-web-links|window\.open/);
  assert.match(screen, /addEventListener\("pagehide", pagehide\)/);
  assert.match(screen, /cover\.current\.style\.display/);
  assert.match(screen, /<div className="relative min-h-0 flex-1">[\s\S]*ref=\{host\}[\s\S]*ref=\{cover\}/);
  assert.match(screen, /position: "absolute", inset: 0, background: "#100e0c"/);
  assert.match(app, /get\("demo"\) === "1" \? <TerminalScreen \/> : <RealTerminalScreen \/>/);
  assert.match(code, /get\("demo"\) === "1"\) \{\s*pair\(\);\s*return;/);
  for (const option of ['autoComplete="off"', 'autoCorrect="off"', 'autoCapitalize="off"', 'spellCheck={false}']) assert.ok(code.includes(option));
});


test("demo mode never opens a socket or posts pairing credentials", async () => {
  const previous = { window: globalThis.window, WebSocket: globalThis.WebSocket, fetch: globalThis.fetch };
  let sockets = 0; let requests = 0;
  try {
    Object.assign(globalThis, { window: { location: { search: "?demo=1" } },
      WebSocket: class { constructor() { sockets++; } },
      fetch: () => { requests++; throw new Error("unexpected fetch"); } });
    const client = new Transport("token", () => {}, () => {});
    client.start();
    await assert.rejects(pairDevice("secret", "12345678"));
    assert.equal(sockets, 0);
    assert.equal(requests, 0);
  } finally { Object.assign(globalThis, previous); }
});


test("forget clears local state without requesting revocation", () => {
  const screen = readFileSync("src/components/latch/real-terminal-screen.tsx", "utf8");
  const body = screen.match(/const forgetMac = useCallback\(\(\) => \{([\s\S]*?)\n {2}\}, \[forget\]\)/)?.[1];
  assert.ok(body);
  assert.match(body, /for \(const tab of tabs\.current\.values\(\)\)/);
  assert.match(body, /tab\.term\.reset\(\)/);
  assert.match(body, /tabs\.current\.clear\(\)/);
  assert.match(body, /localStorage\.removeItem\(DEVICE_KEY\)/);
  assert.match(body, /transport\.current\?\.stop\(\)/);
  assert.match(body, /forget\(\)/);
  assert.doesNotMatch(body, /fetch|revoke|\.send\(/);
});

test("query token and s are never used as pairing or socket credentials", () => {
  const secret = "a".repeat(43);
  assert.equal(parsePairingSecret("", `?token=${secret}&s=${secret}`), null);
  const win = { location: { hash: "", search: `?token=${secret}&s=${secret}`, pathname: "/" },
    history: { replaceState: () => {} }, __latchPair: undefined };
  assert.equal(consumePairingSecret(win as unknown as Window), null);
  assert.equal(socketUrl({ protocol: "https:", host: "example.test", hostname: "example.test" }), "wss://example.test/");
});


test("rate-limited attaches retry at most three times and ignore unrelated errors", () => {
  const original = { WebSocket: globalThis.WebSocket, window: globalThis.window, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const timers: { fn: () => void; delay: number; cancelled: boolean }[] = [];
  class Socket {
    static OPEN = 1; static instance: Socket; readyState = 1; sent: any[] = [];
    onopen?: () => void; onmessage?: (event: { data: string }) => void;
    constructor() { Socket.instance = this; }
    send(value: string) { this.sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; }
    receive(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
  }
  const sid = 'a'.repeat(32);
  try {
    Object.assign(globalThis, { WebSocket: Socket, window: { location: { protocol: 'https:', host: 'x', hostname: 'x', search: '' } },
      setTimeout: (fn: () => void, delay: number) => { const t = { fn, delay, cancelled: false }; timers.push(t); return t; },
      clearTimeout: (t: typeof timers[number] | undefined) => { if (t) t.cancelled = true; } });
    const messages: any[] = []; const client = new Transport('token', m => messages.push(m), () => {});
    client.start(); const ws = Socket.instance; ws.onopen?.(); ws.receive({ t: 'ready' });
    ws.receive({ t: 'sessions', sessions: [{ id: sid, name: 'Shell', kind: 'native', alive: true }] });
    ws.receive({ t: 'error', code: 'rate_limit', operation: 'rename', sid });
    assert.equal(messages.at(-1).code, 'rate_limit');
    for (const delay of [250, 500]) {
      ws.receive({ t: 'error', code: 'rate_limit', operation: 'attach', sid });
      const timer = timers.find(t => t.delay === delay && !t.cancelled)!;
      assert(timer); timer.fn();
    }
    ws.receive({ t: 'error', code: 'rate_limit', operation: 'attach', sid });
    assert.equal(ws.sent.filter(f => f.t === 'attach').length, 3);
    assert.equal(messages.at(-1).code, 'rate_limit');
    client.stop();
  } finally { Object.assign(globalThis, original); }
});

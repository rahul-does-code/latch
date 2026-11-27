import { test } from "node:test";
import assert from "node:assert/strict";
import { Transport } from "./transport.ts";

class Socket {
  static OPEN = 1;
  static all: Socket[] = [];
  readyState = 1;
  sent: { t: string; mode?: string }[] = [];
  onopen?: () => void;
  onclose?: (event: { code: number }) => void;
  onmessage?: (event: { data: string }) => void;
  constructor() { Socket.all.push(this); }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.onclose?.({ code: 1000 }); }
  receive(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
}

for (const [mode, status] of [["keep", "kept"], ["drop", "dropped"]] as const) {
  test(`after ${mode} the phone waits for a tap before reconnecting`, () => {
    const original = { WebSocket: globalThis.WebSocket, window: globalThis.window, setTimeout: globalThis.setTimeout };
    const delays: number[] = [];
    try {
      Socket.all = [];
      Object.assign(globalThis, { WebSocket: Socket,
        window: { location: { protocol: "https:", host: "x", hostname: "x", search: "" } },
        setTimeout: (_fn: () => void, delay: number) => { delays.push(delay); return 0; } });
      const statuses: string[] = [];
      const client = new Transport("token", () => {}, value => statuses.push(value));
      client.start();
      const first = Socket.all[0];
      first.onopen?.(); first.receive({ t: "ready", canDisconnect: true });
      client.send({ t: "disconnect", mode });
      assert.deepEqual(first.sent.at(-1), { t: "disconnect", mode });
      delays.length = 0;
      first.receive({ t: "closing", mode });
      assert.equal(statuses.at(-1), status);
      assert.equal(Socket.all.length, 1);
      assert.deepEqual(delays, [], "no automatic reconnect");
      client.reconnect(); client.reconnect();
      assert.equal(Socket.all.length, 2);
      Socket.all[1].onopen?.(); Socket.all[1].receive({ t: "ready" });
      assert.equal(statuses.at(-1), "connected");
      client.stop();
    } finally { Object.assign(globalThis, original); }
  });
}

test("a connection lost without notice still reconnects by itself", () => {
  const original = { WebSocket: globalThis.WebSocket, window: globalThis.window, setTimeout: globalThis.setTimeout };
  const delays: number[] = [];
  try {
    Socket.all = [];
    Object.assign(globalThis, { WebSocket: Socket,
      window: { location: { protocol: "https:", host: "x", hostname: "x", search: "" } },
      setTimeout: (_fn: () => void, delay: number) => { delays.push(delay); return 0; } });
    const client = new Transport("token", () => {}, () => {});
    client.start(); Socket.all[0].onopen?.(); delays.length = 0;
    Socket.all[0].close();
    assert.equal(delays.length, 1);
    client.stop();
  } finally { Object.assign(globalThis, original); }
});

test("unchanged sizes are not resent, and a throttled resize retries without an error", () => {
  const original = { WebSocket: globalThis.WebSocket, window: globalThis.window, setTimeout: globalThis.setTimeout };
  const timers: { fn: () => void; delay: number }[] = [];
  try {
    Socket.all = [];
    Object.assign(globalThis, { WebSocket: Socket,
      window: { location: { protocol: "https:", host: "x", hostname: "x", search: "" } },
      setTimeout: (fn: () => void, delay: number) => { timers.push({ fn, delay }); return 0; } });
    const seen: string[] = [];
    const client = new Transport("token", message => seen.push(message.t), () => {});
    const sid = "a".repeat(32);
    client.start();
    const socket = Socket.all[0];
    socket.onopen?.(); socket.receive({ t: "ready" });
    socket.receive({ t: "sessions", sessions: [{ id: sid, name: "Shell", kind: "native", alive: true }] });
    const resizes = () => socket.sent.filter(frame => frame.t === "resize").length;
    for (let i = 0; i < 30; i++) client.send({ t: "resize", sid, cols: 80, rows: 24 });
    assert.equal(resizes(), 1);
    client.send({ t: "resize", sid, cols: 90, rows: 24 });
    assert.equal(resizes(), 2);
    socket.receive({ t: "error", code: "rate_limit", operation: "resize", sid });
    assert(!seen.includes("error"));
    timers.find(timer => timer.delay === 1500)!.fn();
    assert.equal(resizes(), 3);
    client.stop();
  } finally { Object.assign(globalThis, original); }
});

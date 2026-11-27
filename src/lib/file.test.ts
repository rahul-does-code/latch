import { test } from "node:test";
import assert from "node:assert/strict";
import { Transport } from "./transport.ts";

class Socket {
  static OPEN = 1;
  static last: Socket;
  readyState = 1;
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor() { Socket.last = this; }
  send() {}
  close() { this.readyState = 3; this.onclose?.(); }
  receive(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
}
const file = { t: "file", id: "a".repeat(43), name: "report.pdf", size: 4, kind: "pdf", mime: "application/pdf" };

async function withClient(run: (client: Transport, socket: Socket, seen: unknown[]) => unknown) {
  const original = { WebSocket: globalThis.WebSocket, window: globalThis.window, setTimeout: globalThis.setTimeout,
    fetch: globalThis.fetch };
  try {
    Object.assign(globalThis, { WebSocket: Socket,
      window: { location: { protocol: "https:", host: "x", hostname: "x", search: "" } }, setTimeout: () => 0 });
    const seen: unknown[] = [];
    const client = new Transport("secret-token", (message) => seen.push(message), () => {});
    client.start();
    Socket.last.onopen?.();
    await run(client, Socket.last, seen);
    client.stop();
  } finally { Object.assign(globalThis, original); }
}

test("a file offer is passed on only when it is well formed and the phone is ready", () =>
  withClient((_client, socket, seen) => {
    socket.receive(file);
    assert.deepEqual(seen, []);
    socket.receive({ t: "ready" });
    seen.length = 0;
    for (const bad of [{ id: "../pair" }, { id: 5 }, { name: "" }, { name: 3 }, { size: -1 },
      { size: 25 * 1024 * 1024 + 1 }, { kind: "html" }, { mime: "text/html" }, { kind: "image", mime: "image/svg+xml" },
      { kind: "text", mime: "application/pdf" }]) socket.receive({ ...file, ...bad });
    assert.deepEqual(seen, []);
    socket.receive(file);
    assert.deepEqual(seen, [file]);
  }));

test("a download posts the token in a header, never in the address, and checks the size", () =>
  withClient(async (client) => {
    const calls: [string, RequestInit][] = [];
    let status = 200;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return new Response("%PDF", { status });
    }) as typeof fetch;
    const offer = file as Parameters<Transport["download"]>[0];
    const data = await client.download(offer);
    assert.equal(new TextDecoder().decode(data), "%PDF");
    assert.equal(calls[0][0], `/file/${file.id}`);
    assert.equal(calls[0][1].method, "POST");
    assert.equal(calls[0][1].cache, "no-store");
    assert.deepEqual(calls[0][1].headers, { Authorization: "Bearer secret-token" });
    await assert.rejects(client.download({ ...offer, size: 9 }), /incomplete/);
    status = 404;
    await assert.rejects(client.download(offer), /expired or was already used.*latch open/);
    status = 403;
    await assert.rejects(client.download(offer), /could not be downloaded/);
    client.stop();
    await assert.rejects(client.download(offer), /Not connected/);
    assert.equal(calls.length, 4);
  }));

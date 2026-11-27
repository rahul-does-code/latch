import type { ClientMessage, ServerMessage, SessionInfo } from "../../daemon/src/protocol";

export const DEVICE_KEY = "latch-device";
export function reconnectDelay(attempt: number, random = Math.random): number {
  return Math.round(Math.min(30_000, 500 * 2 ** Math.min(attempt, 16)) * (0.5 + random() * 0.5));
}

export function socketUrl(location: Pick<Location, "protocol" | "host" | "hostname">): string {
  if (location.protocol === "https:") return `wss://${location.host}/`;
  if (location.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) {
    return `ws://${location.host}/`;
  }
  throw new Error("A secure same-origin connection is required.");
}

export async function pairDevice(secret: string, code: string): Promise<string> {
  if (new URLSearchParams(window.location.search).get("demo") === "1") throw new Error("Pairing is unavailable in demo mode.");
  socketUrl(window.location);
  const response = await fetch("/pair", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ secret, code }), cache: "no-store", credentials: "same-origin",
  });
  if (!response.ok) throw new Error("Pairing failed. Start a new pairing on your Mac and try again.");
  const data: unknown = await response.json();
  if (!data || typeof data !== "object" || !("token" in data) ||
      typeof data.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(data.token) ||
      !("id" in data) || typeof data.id !== "string") throw new Error("Invalid pairing response.");
  localStorage.setItem(DEVICE_KEY, data.token);
  return data.token;
}

export const ERROR_MESSAGES: Record<string, string> = {
  no_session: "This session is no longer available.",
  tmux_failed: "Unable to import the tmux session.",
  no_tmux: "tmux is unavailable.",
  unsupported: "This action is not supported.",
  rate_limit: "Too many requests. Please try again shortly.",
  session_limit: "A maximum of 8 sessions is allowed.",
  notification_failed: "The Mac could not show the required notification.",
  spawn_failed: "Unable to create a shell.",
  revoked: "This phone's access was revoked.",
};

export type FileOffer = Extract<ServerMessage, { t: "file" }>;
const MAX_FILE = 25 * 1024 * 1024;
const FILE_TYPES: Record<FileOffer["kind"], string[]> = {
  image: ["image/png", "image/jpeg", "image/gif", "image/webp", "image/heic", "image/avif"],
  pdf: ["application/pdf"],
  text: ["text/plain"],
};
function validOffer(offer: FileOffer): boolean {
  return typeof offer.id === "string" && /^[A-Za-z0-9_-]{43}$/.test(offer.id) &&
    typeof offer.name === "string" && offer.name.length > 0 && offer.name.length <= 255 &&
    Number.isInteger(offer.size) && offer.size >= 0 && offer.size <= MAX_FILE &&
    Object.hasOwn(FILE_TYPES, offer.kind) && FILE_TYPES[offer.kind].includes(offer.mime);
}

export type Status = "connecting" | "connected" | "disconnected" | "error" | "revoked" | "kept" | "dropped";

export class Transport {
  private socket?: WebSocket;
  private timer?: ReturnType<typeof setTimeout>;
  private stableTimer?: ReturnType<typeof setTimeout>;
  private attempt = 0;
  private stopped = false;
  private parked = false;
  private ready = false;
  private sessions = new Map<string, { info: SessionInfo; lastSeq?: number }>();
  private subscribed = new Set<string>();
  private pending = new Set<string>();
  private attachPending = new Map<string, { tries: number; timer?: ReturnType<typeof setTimeout> }>();
  private attachTimers: ReturnType<typeof setTimeout>[] = [];
  private inputTimers: ReturnType<typeof setTimeout>[] = [];
  private inputNext = 0;
  private initialBurst = true;
  private sizes = new Map<string, { cols: number; rows: number }>();
  private sentSizes = new Map<string, string>();
  private token: string;
  private onMessage: (message: ServerMessage) => void;
  private onStatus: (status: Status) => void;
  constructor(token: string, onMessage: (message: ServerMessage) => void,
    onStatus: (status: Status) => void) {
    this.token = token;
    this.onMessage = onMessage;
    this.onStatus = onStatus;
  }
  start() {
    if (new URLSearchParams(window.location.search).get("demo") !== "1") this.connect();
  }
  /** Connects again after the Mac was told to keep awake or disconnect. */
  reconnect() {
    if (!this.parked || this.stopped) return;
    this.parked = false;
    this.attempt = 0;
    this.connect();
  }
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.stableTimer);
    this.socket?.close();
    this.socket = undefined;
    this.sessions.clear();
    this.subscribed.clear();
    this.pending.clear();
    this.clearAttachPending();
    this.sizes.clear();
    for (const timer of this.attachTimers) clearTimeout(timer);
    this.attachTimers = [];
    for (const timer of this.inputTimers) clearTimeout(timer);
    this.inputTimers = [];
    this.token = "";
  }
  send(message: ClientMessage) {
    if (!this.ready || this.socket?.readyState !== WebSocket.OPEN) return;
    if (message.t === "auth" || message.t === "hello") return;
    if ((message.t === "create" || message.t === "import") && this.sessions.size >= 8) return;
    if ("sid" in message && !this.sessions.has(message.sid)) return;
    if (message.t === "resize" && (![message.cols, message.rows].every(
      n => Number.isInteger(n) && n >= 1 && n <= 500))) return;
    if (message.t === "resize") this.sizes.set(message.sid, { cols: message.cols, rows: message.rows });
    if ((message.t === "input" || message.t === "resize") && !this.subscribed.has(message.sid)) return;
    if (message.t === "resize") {
      // Layout changes fire repeatedly; resending the same size only spends the rate limit.
      const size = `${message.cols}x${message.rows}`;
      if (this.sentSizes.get(message.sid) === size) return;
      this.sentSizes.set(message.sid, size);
    }
    if (message.t === "input") {
      const now = Date.now();
      const delay = Math.max(0, this.inputNext - now);
      const bytes = Math.floor(message.data.length * 3 / 4);
      if (bytes > 1024 || delay) this.inputNext = now + delay + Math.max(32, Math.ceil(bytes * 1000 / (220 * 1024)));
      if (delay) {
        const socket = this.socket;
        const timer = setTimeout(() => {
          this.inputTimers = this.inputTimers.filter(item => item !== timer);
          if (this.ready && socket === this.socket && socket?.readyState === WebSocket.OPEN && this.subscribed.has(message.sid)) socket.send(JSON.stringify(message));
        }, delay);
        this.inputTimers.push(timer);
        return;
      }
    }
    this.socket.send(JSON.stringify(message));
  }
  /** Fetches a file the Mac offered. The link works once. */
  async download(offer: FileOffer, signal?: AbortSignal): Promise<ArrayBuffer> {
    if (this.stopped || !this.token) throw new Error("Not connected to the Mac.");
    const response = await fetch(`/file/${offer.id}`, {
      method: "POST", headers: { Authorization: `Bearer ${this.token}` },
      cache: "no-store", credentials: "same-origin", signal,
    });
    if (response.status === 404) throw new Error("This file link has expired or was already used. Run latch open again.");
    if (!response.ok) throw new Error("The file could not be downloaded.");
    const data = await response.arrayBuffer();
    if (data.byteLength !== offer.size) throw new Error("The download was incomplete. Run latch open again.");
    return data;
  }
  private clearAttachPending(sid?: string) {
    for (const [id, pending] of this.attachPending) {
      if (sid !== undefined && sid !== id) continue;
      clearTimeout(pending.timer);
      this.attachPending.delete(id);
    }
  }
  private sendAttach(sid: string, tries: number) {
    const session = this.sessions.get(sid);
    if (!this.ready || !session?.info.alive) return;
    this.subscribed.add(sid);
    this.sentSizes.delete(sid);
    const pending: { tries: number; timer?: ReturnType<typeof setTimeout> } = { tries };
    this.attachPending.set(sid, pending);
    this.send(session.lastSeq === undefined ? { t: "attach", sid } : { t: "attach", sid, lastSeq: session.lastSeq });
    // Successful attaches can have no replay, so expire the provisional state.
    pending.timer = setTimeout(() => { if (this.attachPending.get(sid) === pending) this.attachPending.delete(sid); }, 2000);
    const size = this.sizes.get(sid);
    if (size) this.send({ t: "resize", sid, ...size });
  }
  private revoke() { this.stop(); this.onStatus("revoked"); }
  private connect() {
    if (this.stopped) return;
    this.onStatus("connecting");
    let ws: WebSocket;
    try { ws = new WebSocket(socketUrl(window.location)); }
    catch { this.onStatus("error"); return; }
    this.socket = ws;
    this.ready = false;
    this.subscribed.clear();
    this.pending.clear();
    this.sentSizes.clear();
    this.initialBurst = true;
    let authenticated = false;
    ws.onopen = () => {
      if (authenticated || this.stopped) return;
      authenticated = true;
      ws.send(JSON.stringify({ t: "auth", token: this.token } satisfies ClientMessage));
      ws.send(JSON.stringify({ t: "hello" } satisfies ClientMessage));
      this.stableTimer = setTimeout(() => { this.attempt = 0; }, 5_000);
    };
    ws.onmessage = (event) => {
      if (this.stopped || typeof event.data !== "string") return;
      let message: ServerMessage;
      try { message = JSON.parse(event.data) as ServerMessage; } catch { ws.close(); return; }
      if (!message || typeof message !== "object") return;
      if (message.t === "error") {
        const code = typeof message.code === "string" ? message.code : "";
        const detail = message as ServerMessage & { operation?: string; sid?: string };
        if (code === "rate_limit" && detail.operation === "resize" && detail.sid) {
          const sid = detail.sid;
          this.sentSizes.delete(sid);
          const timer = setTimeout(() => {
            this.attachTimers = this.attachTimers.filter(item => item !== timer);
            const size = this.sizes.get(sid);
            if (size) this.send({ t: "resize", sid, ...size });
          }, 1500);
          this.attachTimers.push(timer);
          return;
        }
        if (code === "rate_limit" && (detail.operation === undefined || detail.operation === "attach")) {
          const sid = detail.sid ?? [...this.attachPending.keys()].at(-1);
          const pending = sid && this.attachPending.get(sid);
          if (sid && pending) {
            this.clearAttachPending(sid);
            if (pending.tries < 3) {
              this.subscribed.delete(sid);
              const retry = { tries: pending.tries, timer: undefined as ReturnType<typeof setTimeout> | undefined };
              this.attachPending.set(sid, retry);
              retry.timer = setTimeout(() => {
                if (this.attachPending.get(sid) !== retry) return;
                this.attachPending.delete(sid);
                this.sendAttach(sid, pending.tries + 1);
              }, 250 * pending.tries);
              return;
            }
          }
        }
        this.onMessage({ t: "error", code, msg: ERROR_MESSAGES[code] ?? "The request could not be completed." });
        if (code === "revoked") this.revoke();
        return;
      }
      if (message.t === "unpaired") { this.onMessage(message); return; }
      if (message.t === "closing") {
        if (message.mode !== "keep" && message.mode !== "drop") return;
        this.parked = true;
        this.ready = false;
        this.onStatus(message.mode === "keep" ? "kept" : "dropped");
        ws.close();
        return;
      }
      if (message.t === "ready") {
        if (this.ready) return;
        this.ready = true;
        this.send({ t: "list" });
        this.onStatus("connected");
        this.onMessage(message);
        return;
      }
      if (!this.ready) return;
      if (message.t === "file") {
        if (validOffer(message)) this.onMessage(message);
        return;
      }
      if (message.t === "sessions" && Array.isArray(message.sessions)) {
        let attachCount = 0;
        const valid = message.sessions.filter(s => s && typeof s.id === "string" &&
          /^[0-9a-f]{32}$/i.test(s.id) && typeof s.name === "string" &&
          (s.kind === "native" || s.kind === "tmux")).slice(0, 8);
        const ids = new Set(valid.map(s => s.id));
        for (const sid of this.sessions.keys()) if (!ids.has(sid)) {
          this.sessions.delete(sid); this.subscribed.delete(sid); this.sizes.delete(sid); this.clearAttachPending(sid);
        }
        for (const info of valid) {
          const session = this.sessions.get(info.id) ?? { info };
          session.info = info;
          this.sessions.set(info.id, session);
          if (info.alive && !this.subscribed.has(info.id) && !this.pending.has(info.id) && !this.attachPending.has(info.id)) {
            this.pending.add(info.id);
            const index = attachCount++;
            const delay = !this.initialBurst || index < 4 ? 0 : 10_100;
            const attach = () => {
              this.pending.delete(info.id);
              if (!this.ready || !this.sessions.get(info.id)?.info.alive) return;
              this.sendAttach(info.id, 1);
            };
            if (delay) this.attachTimers.push(setTimeout(attach, delay));
            else attach();
          }
        }
        this.initialBurst = false;
        this.onMessage({ t: "sessions", sessions: valid });
        return;
      }
      if (message.t === "output") {
        const session = this.sessions.get(message.sid);
        if (!session || !this.subscribed.has(message.sid) || !Number.isSafeInteger(message.seq) ||
            message.seq < 0 || typeof message.data !== "string" ||
            (session.lastSeq !== undefined && message.seq <= session.lastSeq)) return;
        this.clearAttachPending(message.sid);
        session.lastSeq = message.seq;
      } else if (message.t === "exit") {
        if (!this.sessions.has(message.sid) || !this.subscribed.has(message.sid)) return;
        this.subscribed.delete(message.sid);
      } else if (message.t !== "tmuxSessions" || !Array.isArray(message.names)) return;
      this.onMessage(message);
    };
    ws.onclose = () => {
      clearTimeout(this.stableTimer);
      this.ready = false;
      for (const timer of this.attachTimers) clearTimeout(timer);
      this.attachTimers = [];
      for (const timer of this.inputTimers) clearTimeout(timer);
      this.inputTimers = []; this.inputNext = 0;
      this.pending.clear();
      this.clearAttachPending();
      if (this.stopped || this.parked) return;
      this.onStatus("disconnected");
      this.timer = setTimeout(() => this.connect(), reconnectDelay(this.attempt++));
    };
    ws.onerror = () => ws.close();
  }
}

export function encodeInput(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
export function encodeInputChunks(input: string): string[] {
  const chunks: string[] = [];
  let chunk = "", size = 0;
  const encoder = new TextEncoder();
  for (const char of input) {
    const bytes = encoder.encode(char).length;
    if (size + bytes > 32768) { chunks.push(encodeInput(chunk)); chunk = ""; size = 0; }
    chunk += char; size += bytes;
  }
  if (chunk) chunks.push(encodeInput(chunk));
  return chunks;
}
export function decodeOutput(data: string): Uint8Array {
  return Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
}

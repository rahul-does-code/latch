import { createHash, randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { closeSync, createReadStream, readdirSync, readFileSync, lstatSync, existsSync } from 'node:fs';
import { pipeline } from 'node:stream';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Socket } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { Pairing } from './pairing.js';
import { resolveHost } from './bind.js';
import { type Terminal, type SpawnSpec } from './pty.js';
import { SessionManager } from './session-manager.js';
import { FileOffers, openShareFile, ShowRefused, type ShareFile } from './file-offers.js';
import { readSettings, type Settings } from './settings.js';
import { Tmux, validTmuxName, type TmuxOptions } from './tmux.js';
import { Store } from './store.js';
import { NO_SESSION, validateClientFrame, type ServerMessage, type StopMode } from './protocol.js';
export { resolveHost } from './bind.js';
export type { Terminal } from './pty.js';

export const MAX_FRAME = 64 * 1024;
/** An installed copy carries the phone app beside the daemon. The other paths exist only in a checkout. */
export function bundledUiDir(): string | undefined {
  const paths = import.meta.url.endsWith('.ts') ? ['../../dist/client', '../../dist'] : ['./ui', '../../dist'];
  return paths.map(path => fileURLToPath(new URL(path, import.meta.url))).find(existsSync);
}
type State = { deviceId?: string; attached: boolean; alive: boolean; peer: string;
  input: { time: number; bytes: number }[]; subscriptions: Set<string>;
  /** Order in which phones last connected or typed. */
  used: number };
interface Options {
  origin: string; host?: string; uiDir?: string; port: number; store: Store; terminal?: Terminal;
  clock?: () => bigint; authTimeout?: number; scrollbackBytes?: number;
  notify?: (event: string, id: string, peer: string, deviceId: string) => boolean | Promise<boolean>;
  phoneWithdrawn?: boolean;
  warn?: (message: string) => void;
  tmux?: TmuxOptions;
  spawnTerminal?: (spec: SpawnSpec) => Terminal;
  /** Starts a process that holds the Mac awake. */
  awake?: (args: string[]) => ChildProcess;
  /** Present when a paired phone may stop Latch. */
  onDisconnect?: (mode: StopMode) => void;
  disconnectInfo?: () => { tailscaleWillStop: boolean; lid: boolean };
  /** Files shown to a phone must live inside this folder. */
  home?: string;
}

export class LatchServer {
  private pairing: Pairing;
  private phoneWithdrawn: boolean;
  private tmux: Tmux;
  private sessions: SessionManager;
  private budgets = new Map<string, number[]>();
  private helloBudgets = new Map<string, number[]>();
  private usageBudgets = new Map<string, number[]>();
  private sessionNotices = new Map<string, number>();
  private revokeGeneration = 0;
  private offers: FileOffers;
  private uses = 0;
  /** The device that last typed in each session. */
  private typists = new Map<string, string>();
  /** Where a file waits when no phone is connected. */
  private lastPhone?: { deviceId: string; peer: string };
  private sockets = new Map<WebSocket, State>();
  private wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME,
    perMessageDeflate: false });
  private http = createServer((req, res) => this.request(req, res));
  private pingTimer: NodeJS.Timeout;
  private storeTimer?: NodeJS.Timeout;
  private caffeinate?: { process: ChildProcess; keep: boolean };
  private keepAwake = false;
  private closed = false;
  private host: string;
  private unauth = new Set<Socket>();
  private scriptHashes = '';
  private ui = new Map<string, { data: Buffer; type: string }>();

  constructor(private opts: Options) {
    this.phoneWithdrawn = opts.phoneWithdrawn ?? false;
    this.host = resolveHost(opts.host);
    this.tmux = new Tmux(opts.tmux);
    const uiDir = opts.uiDir ?? bundledUiDir();
    if (uiDir && existsSync(uiDir)) {
      const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
      const walk = (dir: string, prefix = '') => {
        for (const name of readdirSync(dir)) {
          if (name.startsWith('.')) continue;
          const path = join(dir, name), key = `${prefix}/${name}`;
          const stat = lstatSync(path);
          if (stat.isSymbolicLink()) continue;
          if (stat.isDirectory()) walk(path, key);
          else if (stat.isFile()) this.ui.set(key, { data: readFileSync(path), type: types[extname(name).toLowerCase()] ?? 'application/octet-stream' });
        }
      };
      if (!lstatSync(uiDir).isSymbolicLink() && lstatSync(uiDir).isDirectory()) walk(uiDir);
    }
    const index = this.ui.get('/index.html')?.data.toString('utf8') ?? '';
    this.scriptHashes = [...index.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
      .filter(match => !/(?:^|\s)src\s*=/i.test(match[1]))
      .map(match => ` 'sha256-${createHash('sha256').update(match[2]).digest('base64')}'`).join('');
    this.http.maxConnections = 32;
    // A revoke written straight to devices.json (offline CLI, or a daemon whose control socket was removed)
    // must still cut live phones off. Unreadable store fails closed.
    this.storeTimer = setInterval(() => this.syncStore(), 2000);
    this.storeTimer.unref?.();
    this.http.headersTimeout = 10_000;
    this.http.requestTimeout = 15_000;
    this.http.on('connection', socket => {
      if (this.unauth.size >= 8) { socket.destroy(); return; }
      this.unauth.add(socket);
      socket.once('close', () => this.unauth.delete(socket));
    });
    const url = new URL(opts.origin);
    if (url.origin !== opts.origin) throw new Error('Invalid origin');
    this.pairing = new Pairing(opts.clock);
    this.offers = new FileOffers(opts.clock);
    this.sessions = new SessionManager({
      spawn: opts.spawnTerminal ?? (opts.terminal ? () => opts.terminal! : undefined), ringBytes: opts.scrollbackBytes,
      output: (sid, seq, data) => {
        for (const [ws, state] of this.sockets) if (state.subscriptions.has(sid))
          this.send(ws, { t: 'output', sid, seq, data: data.toString('base64') });
      },
      exit: (sid, code) => {
        for (const [ws, state] of this.sockets) if (state.subscriptions.delete(sid))
          this.send(ws, { t: 'exit', sid, code });
        this.typists.delete(sid);
        this.hold();
      },
    });
    this.http.on('upgrade', (req, socket, head) => {
      if (this.phoneWithdrawn || !this.validHost(req) || req.url !== '/' || req.headers.origin !== opts.origin) {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        return;
      }
      this.wss.handleUpgrade(req, socket, head, ws => this.connect(ws, req));
    });
    this.pingTimer = setInterval(() => {
      for (const [ws, state] of this.sockets) {
        if (!state.deviceId) continue;
        if (!state.alive) ws.terminate();
        else { state.alive = false; ws.ping(); }
      }
    }, 15_000);

  }
  get hasUi() { return this.ui.has('/index.html'); }
  get phoneCount() { return new Set([...this.sockets.values()].filter(s => s.attached).map(s => s.deviceId)).size; }
  /** Holds the Mac awake even with no phone connected. */
  setKeepAwake(keep: boolean) { this.keepAwake = keep; this.hold(); }
  async listen() {
    await new Promise<void>((resolve, reject) => {
      this.http.once('error', reject);
      this.http.listen(this.opts.port, this.host, () => {
        this.http.off('error', reject);
        resolve();
      });
    });
    return this.http.address();
  }
  openPairing(onEnd?: () => void) {
    if (this.phoneWithdrawn) throw new Error('Phone path unavailable');
    return this.pairing.open(onEnd);
  }
  closePairing() { this.pairing.close(); }
  get pairingOpen() { return this.pairing.isOpen; }
  private validHost(req: IncomingMessage) {
    const origin = new URL(this.opts.origin);
    if (['localhost', '127.0.0.1'].includes(origin.hostname)) {
      const address = this.http.address();
      const port = address && typeof address !== 'string' ? address.port : this.opts.port;
      return req.headers.host === `127.0.0.1:${port}` ||
        (origin.hostname === 'localhost' && req.headers.host === `localhost:${port}`);
    }
    return req.headers.host === origin.host;
  }
  private headers(res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self'; " +
      "style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; " +
      "form-action 'self'");
  }
  private request(req: IncomingMessage, res: ServerResponse) {
    this.headers(res);
    if (!this.validHost(req)) { res.writeHead(404).end(); return; }
    if (req.url?.startsWith('/file/')) { this.download(req, res); return; }
    if (req.url !== '/pair' || req.method !== 'POST') {
      if ((req.method === 'GET' || req.method === 'HEAD') && req.url) {
        const raw = req.url.split('?')[0];
        try {
          const path = decodeURIComponent(raw);
          if (!path.startsWith('/') || path.includes('\\') || path.includes('\0') ||
              path.split('/').some(part => part.startsWith('.'))) throw new Error('Invalid path');
          const item = this.ui.get(path === '/' ? '/index.html' : path) ??
            (!extname(path) ? this.ui.get('/index.html') : undefined);
          if (item) {
            // xterm.js injects styles at runtime; scripts remain restricted to self.
            res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self'${this.scriptHashes}; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Content-Type', item.type);
            res.writeHead(200).end(req.method === 'HEAD' ? undefined : item.data);
            return;
          }
        } catch { /* invalid path */ }
      }
      res.writeHead(404).end(); return;
    }
    if (this.phoneWithdrawn || req.headers.origin !== this.opts.origin) { res.writeHead(403).end(); return; }
    res.setHeader('Access-Control-Allow-Origin', this.opts.origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Content-Type', 'application/json');
    const fail = () => res.writeHead(403).end('{"error":"pairing failed"}');
    const timer = setTimeout(() => req.socket.destroy(), 5000);
    timer.unref();
    let size = 0;
    const chunks: Buffer[] = [];
    const cleanup = () => clearTimeout(timer);
    req.on('error', cleanup);
    req.on('aborted', cleanup);
    req.on('close', cleanup);
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 2048) { cleanup(); req.socket.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', async () => {
      cleanup();
      try {
        let body: unknown;
        try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { /* invalid */ }
        if (!this.pairing.attempt(body)) { fail(); return; }
        const id = randomBytes(16).toString('hex');
        const generation = this.revokeGeneration;
        if (!await this.notify('pair', id, this.peer(req)) || this.phoneWithdrawn ||
            generation !== this.revokeGeneration) { fail(); return; }
        const { token, device } = this.opts.store.add('Phone', id);
        res.writeHead(200).end(JSON.stringify({ token, id: device.id }));
      } catch { if (!res.headersSent) res.writeHead(500).end(); }
    });
  }
  /** Hands a checked file to the phone it was offered to, once. */
  private download(req: IncomingMessage, res: ServerResponse) {
    const id = /^\/file\/([A-Za-z0-9_-]{43})$/.exec(req.url!)?.[1];
    if (!id || req.method !== 'POST') { res.writeHead(404).end(); return; }
    req.on('error', () => {});
    req.resume();
    // A POST, so that the browser always sends Origin.
    if (this.phoneWithdrawn || req.headers.origin !== this.opts.origin) { res.writeHead(403).end(); return; }
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')?.[1];
    let device;
    try { device = token ? this.opts.store.authenticate(token) : undefined; } catch { /* fail closed */ }
    if (!device) { res.writeHead(403).end(); return; }
    this.unauth.delete(req.socket);
    const file = this.offers.take(id, device.id);
    if (!file) { res.writeHead(404).end(); return; }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Length', file.size);
    res.writeHead(200);
    if (!file.size) { closeSync(file.fd); res.end(); return; }
    // Never send more than was checked, even if the file has grown since.
    const stream = createReadStream('', { fd: file.fd, start: 0, end: file.size - 1 });
    // A file that shrank cannot fill the promised length, so cut the response off.
    stream.once('end', () => { if (stream.bytesRead < file.size) res.destroy(); });
    pipeline(stream, res, () => {});
  }

  /**
   * Offers a file on this Mac to one phone. Only the control socket calls this.
   * If no phone is connected, it waits for the one used last.
   */
  async openFile(path: string, session?: string):
    Promise<{ name: string; connected: boolean; minutes: Settings['linkMinutes'] }> {
    if (this.phoneWithdrawn) throw new ShowRefused('Phones cannot reach Latch right now. Check `latch status` and Tailscale.');
    const live = this.fileTarget(session)?.[1];
    const target = live ? { deviceId: live.deviceId!, peer: live.peer } : this.lastPhone;
    if (!target || !this.paired(target.deviceId)) {
      throw new ShowRefused('No phone is connected. Open Latch on your phone, then try again.');
    }
    const file: ShareFile = openShareFile(path, this.opts.home);
    let offered = false;
    try {
      const generation = this.revokeGeneration;
      if (!await this.notify('open-file', file.name, target.peer, target.deviceId)) {
        throw new ShowRefused('The Mac could not show the required notification, so nothing was sent.');
      }
      if (generation !== this.revokeGeneration || this.phoneWithdrawn || !this.paired(target.deviceId)) {
        throw new ShowRefused('Access changed before the file was sent. Try again.');
      }
      const minutes = readSettings(this.opts.store.dir).linkMinutes;
      // Only the newest unused file waits for a phone.
      this.offers.drop(device => device === target.deviceId);
      this.offers.add(target.deviceId, file, minutes === 'unlimited' ? undefined : minutes * 60_000);
      offered = true;
      // The phone may have reconnected while the notification was shown.
      const socket = [...this.sockets].filter(([ws, s]) => s.attached && s.deviceId === target.deviceId &&
        ws.readyState === WebSocket.OPEN).sort(([, a], [, b]) => b.used - a.used)[0]?.[0];
      if (socket) this.sendPendingFiles(socket, target.deviceId);
      return { name: file.name, connected: !!socket, minutes };
    } finally { if (!offered) closeSync(file.fd); }
  }

  private paired(deviceId: string) {
    try { return this.opts.store.list().some(device => device.id === deviceId); } catch { return false; }
  }

  private sendPendingFiles(ws: WebSocket, deviceId: string) {
    for (const [id, file] of this.offers.pending(deviceId)) {
      this.send(ws, { t: 'file', id, name: file.name, size: file.size, kind: file.kind, mime: file.mime });
    }
  }

  /** The phone that last typed in the asking tab. Otherwise the phone used most recently. */
  private fileTarget(session?: string): [WebSocket, State] | undefined {
    const live = [...this.sockets].filter(([ws, s]) => s.attached && ws.readyState === WebSocket.OPEN)
      .sort(([, a], [, b]) => b.used - a.used);
    const typist = session && this.sessions.has(session) ? this.typists.get(session) : undefined;
    return live.find(([, s]) => s.deviceId === typist) ?? live[0];
  }

  private peer(req: IncomingMessage) {
    const address = req.socket.remoteAddress || 'unknown';
    const login = req.headers['tailscale-user-login'];
    return address === '127.0.0.1' && typeof login === 'string' && /^[A-Za-z0-9._+@-]{1,128}$/.test(login) ? `${address} (${login})` : address;
  }

  private connect(ws: WebSocket, req: IncomingMessage) {
    if (this.phoneWithdrawn) { ws.terminate(); return; }
    const state: State = { attached: false, alive: true, peer: this.peer(req),
      input: [], subscriptions: new Set(), used: 0 };
    this.sockets.set(ws, state);
    const timeout = this.opts.authTimeout ?? 5000;
    const deadline = process.hrtime.bigint() + BigInt(timeout) * 1_000_000n;
    const timer = setTimeout(() => { if (!state.deviceId) ws.terminate(); }, timeout);
    ws.on('pong', () => { state.alive = true; });
    ws.on('error', () => {});
    ws.on('close', () => { clearTimeout(timer); this.sockets.delete(ws); this.hold(); });
    let messages = Promise.resolve();
    ws.on('message', (raw, binary) => {
      messages = messages.then(async () => {
      if (ws.readyState !== WebSocket.OPEN || this.phoneWithdrawn) return;
      if (binary) { ws.close(1003, 'Text required'); return; }
      let msg: unknown;
      try { msg = JSON.parse(raw.toString()); } catch { ws.close(1007); return; }
      if (!state.deviceId) {
        if (process.hrtime.bigint() >= deadline) { ws.terminate(); return; }
        if (!validateClientFrame(msg) || msg.t !== 'auth') { ws.close(1008); return; }
        try {
          const device = this.opts.store.authenticate(msg.token);
          if (!device) { this.send(ws, { t: 'error', code: 'revoked' }); ws.close(1008, 'Unknown token'); return; }
          if ([...this.sockets.values()].filter(s => s.deviceId === device.id).length >= 8) { ws.close(1008); return; }
          state.deviceId = device.id; this.unauth.delete(req.socket); clearTimeout(timer);
        } catch { ws.close(1011); }
        return;
      }
      if (!state.attached) {
        if (!validateClientFrame(msg) || msg.t !== 'hello') { this.send(ws, NO_SESSION); return; }
        if (!this.budget(state.deviceId, this.helloBudgets, 20)) { this.send(ws, { t: 'error', code: 'rate_limit', msg: 'Rate limit' }); ws.close(1008); return; }
        if (!await this.notify('attach', state.deviceId, state.peer)) { ws.close(1011); return; }
        if (ws.readyState !== WebSocket.OPEN || this.phoneWithdrawn) return;
        state.attached = true;
        state.used = ++this.uses;
        this.lastPhone = { deviceId: state.deviceId, peer: state.peer };
        this.send(ws, { t: 'ready', ...(this.opts.onDisconnect ?
          { canDisconnect: true, ...this.opts.disconnectInfo?.() } : {}) });
        // A file the phone missed, for example while it was in another app.
        this.sendPendingFiles(ws, state.deviceId);
        return;
      }
      if (!validateClientFrame(msg)) { this.send(ws, NO_SESSION); return; }
      if (msg.t === 'hello') { ws.close(1008); return; }
      if (msg.t === 'unpair') {
        // A phone may always remove its own access; no notification gate (it only reduces access).
        const id = state.deviceId;
        void this.notify('unpair', 'this phone', state.peer, id);
        this.opts.store.revoke(id);
        this.offers.drop(device => device === id);
        const drop = () => { for (const [other, s] of this.sockets) if (s.deviceId === id) other.terminate(); };
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'unpaired' }), drop); else drop();
        return;
      }
      if (msg.t === 'disconnect') {
        if (!this.opts.onDisconnect) { this.send(ws, { t: 'error', code: 'unsupported' }); return; }
        if (msg.mode === 'drop') {
          // Like unpair, dropping only reduces access, so a failed notification does not block it.
          void this.notify('disconnect', 'Latch', state.peer, state.deviceId);
          this.opts.onDisconnect('drop');
          return;
        }
        if (!this.budget(state.deviceId)) {
          const error = { t: 'error' as const, code: 'rate_limit', msg: 'Rate limit', operation: msg.t };
          this.send(ws, error); return;
        }
        const generation = this.revokeGeneration;
        if (!await this.notify('keep-awake', 'this Mac', state.peer, state.deviceId)) {
          this.send(ws, { t: 'error', code: 'notification_failed', msg: 'Notification unavailable' }); return;
        }
        if (generation !== this.revokeGeneration || ws.readyState !== WebSocket.OPEN) return;
        this.opts.onDisconnect('keep');
        this.send(ws, { t: 'closing', mode: 'keep' });
        ws.close(1000, 'kept');
        return;
      }
      const usage = ['attach', 'resize', 'list'].includes(msg.t);
      const limited = usage ? !this.budget(state.deviceId, this.usageBudgets, 16) :
        ['create', 'close', 'rename', 'tmuxList', 'import'].includes(msg.t) && !this.budget(state.deviceId);
      if (limited) {
        const error = { t: 'error' as const, code: 'rate_limit', msg: 'Rate limit', operation: msg.t,
          ...('sid' in msg ? { sid: msg.sid } : {}) };
        this.send(ws, error); return;
      }
      if (msg.t === 'tmuxList') {
        void this.tmux.list().then(names => {
          if (!state.attached || !state.deviceId || ws.readyState !== WebSocket.OPEN) return;
          this.send(ws, { t: 'tmuxSessions', names: names ?? [] });
          if (!names) this.send(ws, { t: 'error', code: 'no_tmux', msg: 'tmux unavailable' });
        });
        return;
      }
      if (msg.t === 'import') {
        if (!validTmuxName(msg.tmux)) { this.send(ws, NO_SESSION); return; }
        const generation = this.revokeGeneration;
        if (!await this.notify('import', msg.tmux, state.peer, state.deviceId)) {
          this.send(ws, { t: 'error', code: 'notification_failed', msg: 'Notification unavailable' });
          return;
        }
        if (generation !== this.revokeGeneration || ws.readyState !== WebSocket.OPEN) return;
        void this.sessions.importTmux(this.tmux, msg.tmux, msg.name ?? msg.tmux.slice(0, 40))
          .then(result => {
            if (ws.readyState !== WebSocket.OPEN || generation !== this.revokeGeneration) return;
            if (result === 'ok') {
              this.send(ws, { t: 'sessions', sessions: this.sessions.list() });
            }
            else if (result === 'limit') this.send(ws, { t: 'error', code: 'session_limit', msg: 'Session limit' });
            else if (result !== 'cancelled') this.send(ws, { t: 'error', code: 'tmux_failed', msg: 'Unable to import tmux session' });
          });
        return;
      }
      if (msg.t === 'list') { this.send(ws, { t: 'sessions', sessions: this.sessions.list() }); return; }
      if (msg.t === 'create') {
        const generation = this.revokeGeneration;
        if (!await this.notify('create', msg.name ?? 'Shell', state.peer, state.deviceId)) { this.send(ws, { t: 'error', code: 'notification_failed', msg: 'Notification unavailable' }); return; }
        if (generation !== this.revokeGeneration || ws.readyState !== WebSocket.OPEN) return;
        try { const created = this.sessions.create(msg.name); if (!created) { this.send(ws, { t: 'error', code: 'session_limit', msg: 'Session limit' }); return; } }
        catch { this.send(ws, { t: 'error', code: 'spawn_failed', msg: 'Unable to create session' }); return; }
        this.send(ws, { t: 'sessions', sessions: this.sessions.list() }); return;
      }
      if ('sid' in msg) {
        if (!this.sessions.has(msg.sid)) { this.send(ws, NO_SESSION); return; }
        if (msg.t === 'attach') {
          const info = this.sessions.list().find(s => s.id === msg.sid)!;
          if (!info.alive) { this.send(ws, NO_SESSION); return; }
          const notice = `${info.kind}: ${info.name}${this.sessions.tmuxName(msg.sid) ? ` (${this.sessions.tmuxName(msg.sid)})` : ''}`;
          const key = JSON.stringify([state.deviceId, msg.sid, notice, state.peer]);
          const now = performance.now();
          for (const [entry, time] of this.sessionNotices) if (now - time >= 60_000) this.sessionNotices.delete(entry);
          if (!this.sessionNotices.has(key)) {
            if (!await this.notify('session-attach', notice, state.peer, state.deviceId)) { this.send(ws, { t: 'error', code: 'notification_failed', msg: 'Notification unavailable' }); return; }
            this.sessionNotices.set(key, performance.now());
          }
          if (ws.readyState !== WebSocket.OPEN || this.phoneWithdrawn || !this.sessions.has(msg.sid)) return;
          state.subscriptions.add(msg.sid);
          this.sessions.replay(msg.sid, msg.lastSeq, (seq, data) => this.send(ws, { t: 'output', sid: msg.sid, seq, data: data.toString('base64') }));
          this.hold(); return;
        }
        if (msg.t === 'close') {
          if (!await this.notify('close', this.sessions.list().find(s => s.id === msg.sid)!.name, state.peer, state.deviceId)) { this.send(ws, { t: 'error', code: 'notification_failed', msg: 'Notification unavailable' }); return; }
          if (ws.readyState !== WebSocket.OPEN || this.phoneWithdrawn) return;
          this.sessions.close(msg.sid);
          this.typists.delete(msg.sid);
          for (const s of this.sockets.values()) s.subscriptions.delete(msg.sid);
          this.hold(); this.send(ws, { t: 'sessions', sessions: this.sessions.list() }); return;
        }
        if (msg.t === 'rename') {
          if (this.sessions.tmuxName(msg.sid) && !await this.notify('rename', msg.name, state.peer, state.deviceId)) {
            this.send(ws, { t: 'error', code: 'notification_failed', msg: 'Notification unavailable' }); return;
          }
          if (ws.readyState !== WebSocket.OPEN || this.phoneWithdrawn) return;
          this.sessions.rename(msg.sid, msg.name); this.send(ws, { t: 'sessions', sessions: this.sessions.list() }); return; }
        if (!state.subscriptions.has(msg.sid)) { this.send(ws, NO_SESSION); return; }
        const data = msg.t === 'input' ? Buffer.from(msg.data, 'base64') : undefined;
        if (msg.t === 'input' && data!.toString('base64') !== msg.data) { this.send(ws, NO_SESSION); return; }
        if (data && data.length > 32768) { this.send(ws, { t: 'error', code: 'input_too_large' }); return; }
        const now = Number(process.hrtime.bigint() / 1_000_000n);
        state.input = state.input.filter(entry => now - entry.time < 1000);
        state.input.push({ time: now, bytes: data?.length ?? 0 });
        if (state.input.length > 32 || state.input.reduce((n, e) => n + e.bytes, 0) > 256 * 1024) return;
        if (msg.t === 'input') {
          state.used = ++this.uses;
          this.lastPhone = { deviceId: state.deviceId, peer: state.peer };
          this.typists.set(msg.sid, state.deviceId);
          this.sessions.input(msg.sid, data!.toString('utf8'));
        }
        else if (msg.t === 'resize') this.sessions.resize(msg.sid, msg.cols, msg.rows);
        return;
      }
      this.send(ws, NO_SESSION);
      }).catch(() => ws.terminate());
    });
  }
  private async notify(event: string, id: string, peer: string, deviceId?: string) {
    const clean = (value: string) => value.replace(/[\x00-\x1f\x7f-\x9f]/g, '');
    let delivered = false;
    try { delivered = await this.opts.notify?.(clean(event), clean(id), clean(peer), clean(deviceId ?? id)) === true; } catch { /* fail closed */ }
    if (!delivered) (this.opts.warn ?? console.error)('notification not delivered: refusing');
    return delivered;
  }
  private budget(id: string, budgets = this.budgets, limit = 4) {
    const now = Number(process.hrtime.bigint() / 1_000_000n);
    for (const [key, times] of budgets) {
      if (!times.some(t => now - t < 10_000)) budgets.delete(key);
    }
    const recent = (budgets.get(id) ?? []).filter(t => now - t < 10_000);
    if (recent.length >= limit) { budgets.set(id, recent); return false; }
    recent.push(now); budgets.set(id, recent); return true;
  }
  private send(ws: WebSocket, msg: ServerMessage) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 1024 * 1024) { ws.terminate(); return; }
    ws.send(JSON.stringify(msg));
  }
  /** Tells connected phones why they are about to lose the Mac. Resolves once sent, or after a second. */
  async announceClosing(mode: StopMode): Promise<void> {
    const sends = [...this.sockets].filter(([ws, state]) => state.attached && ws.readyState === WebSocket.OPEN)
      .map(([ws]) => new Promise<void>(resolve => ws.send(JSON.stringify({ t: 'closing', mode }), () => resolve())));
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(sends), new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); })]);
    clearTimeout(timer);
  }
  setPhoneWithdrawn(withdrawn: boolean) {
    this.phoneWithdrawn = withdrawn;
    if (withdrawn) { this.offers.drop(); this.closePairing(); this.sessions.wipeAll(); this.closeAllSockets('serve withdrawn'); }
  }
  syncStore() {
    let ids: Set<string> | undefined;
    try { ids = new Set(this.opts.store.list().map(d => d.id)); } catch { /* fail closed */ }
    this.offers.drop(device => !ids?.has(device));
    let dropped = false;
    for (const [ws, state] of this.sockets) {
      if (state.deviceId && (!ids || !ids.has(state.deviceId))) { ws.terminate(); dropped = true; }
    }
    if (dropped && (!ids || ids.size === 0)) { this.revokeGeneration++; this.sessions.wipeAll(); }
  }
  closeAllSockets(_reason: string) {
    this.revokeGeneration++;
    for (const ws of this.sockets.keys()) ws.terminate();
  }
  revoke(id: string) {
    const removed = this.opts.store.revoke(id);
    this.offers.drop(device => id === '--all' || device === id);
    if (id === '--all') this.revokeGeneration++;
    if (removed) {
      for (const [ws, state] of this.sockets) {
        if (state.deviceId && (id === '--all' || state.deviceId === id)) ws.terminate();
      }
      if (id === '--all') this.sessions.wipeAll();
    }
    if (id === '--all' && !removed) this.sessions.wipeAll();
    return removed;
  }
  private hold() {
    if (!this.opts.awake && process.platform !== 'darwin') return;
    const needed = !this.closed && (this.keepAwake || [...this.sockets.values()].some(state => state.subscriptions.size > 0));
    if (this.caffeinate && (!needed || this.caffeinate.keep !== this.keepAwake)) {
      this.caffeinate.process.kill(); this.caffeinate = undefined;
    }
    if (!needed || this.caffeinate) return;
    // Detached so closing the terminal does not end it; -w ties it to this process instead.
    const args = [this.keepAwake ? '-is' : '-i', '-w', String(process.pid)];
    const child = this.opts.awake?.(args) ?? spawn('/usr/bin/caffeinate', args, { stdio: 'ignore', detached: true });
    const held = { process: child, keep: this.keepAwake };
    this.caffeinate = held;
    child.on?.('error', () => { if (this.caffeinate === held) this.caffeinate = undefined; });
  }
  async close() {
    this.closed = true;
    this.pairing.close();
    this.offers.drop();
    this.sessions.shutdown();
    clearInterval(this.pingTimer);
    clearInterval(this.storeTimer);
    this.caffeinate?.process.kill();
    this.caffeinate = undefined;
    for (const ws of this.sockets.keys()) ws.terminate();
    this.wss.close();
    await new Promise<void>(resolve => { this.http.close(() => resolve()); this.http.closeAllConnections(); });
  }
}

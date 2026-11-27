import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createTerminal, loginShellSpec, type SpawnSpec, type Terminal } from './pty.js';
import type { SessionInfo } from './protocol.js';
import type { Tmux } from './tmux.js';
import { registerPtyRegistry } from './pty-registry.js';

export function processStartTime(pid: number, run: typeof execFile = execFile): Promise<string | undefined> {
  return new Promise(resolve => {
    try {
      run('/bin/ps', ['-o', 'lstart=', '-p', String(pid)],
        { encoding: 'utf8', timeout: 2000 }, (error, stdout) => {
          const result = stdout.trim();
          resolve(!error && result && !result.includes('\n') ? result : undefined);
        });
    } catch { resolve(undefined); }
  });
}

const newSessionId = () => randomBytes(16).toString('hex');

type Entry = { seq: number; data: Buffer };
type Session = { info: SessionInfo; terminal: Terminal; seq: number; ring: Entry[]; bytes: number; start?: Promise<string | undefined>; tmuxName?: string; verified: boolean; exited: boolean; missing: number };
export interface SessionOptions {
  spawn?: (spec: SpawnSpec) => Terminal;
  startTime?: (pid: number) => string | undefined | Promise<string | undefined>;
  signal?: (pid: number, signal: NodeJS.Signals) => void;
  delay?: (fn: () => void, ms: number) => unknown;
  ringBytes?: number;
  output?: (sid: string, seq: number, data: Buffer) => void;
  exit?: (sid: string, code: number) => void;
}
export class SessionManager {
  private sessions = new Map<string, Session>();
  private generation = 0;
  private reserved = 0;
  private pending = new Map<string, Session | undefined>();
  private pollTimer?: NodeJS.Timeout;
  private tmux?: Tmux;
  private unregisterRegistry = registerPtyRegistry(() => [...this.sessions.values(), ...[...this.pending.values()].filter((s): s is Session => !!s)]
    .filter(s => s.info.alive)
    .flatMap(s => [s.terminal.fd, s.terminal._pty].filter(
      (item): item is number | string => item !== undefined)));
  private unregisterPanes = registerPtyRegistry(async () => {
    if (![...this.sessions.values(), ...this.pending.values()].some(s => s?.info.alive && s.tmuxName)) return [];
    const panes = await this.tmux?.panes();
    if (!panes) throw new Error('Cannot verify tmux panes');
    return panes;
  });
  constructor(private opts: SessionOptions = {}) {}
  list(): SessionInfo[] { return [...this.sessions.values()].map(s => ({ ...s.info })); }
  tmuxName(sid: string) { return this.sessions.get(sid)?.tmuxName; }
  has(sid: string) { return this.sessions.has(sid); }
  create(name = 'Shell'): SessionInfo | undefined {
    if (this.sessions.size + this.reserved >= 8) return;
    const generation = this.generation;
    this.reserved++;
    try {
      const id = newSessionId();
      const session = this.spawnSession(name, 'native', loginShellSpec(id), undefined, id);
      if (generation !== this.generation) { this.kill(session); return; }
      this.sessions.set(session.info.id, session);
      return { ...session.info };
    } finally { this.reserved--; }
  }
  private spawnSession(name: string, kind: 'native' | 'tmux', spec: SpawnSpec,
    tmuxName?: string, id = newSessionId()): Session {
    const terminal = (this.opts.spawn ?? createTerminal)(spec);
    const pid = terminal.pid;
    const session: Session = { info: { id, name, kind,
      createdAt: new Date().toISOString(), alive: true, cols: 80, rows: 24 },
      terminal, seq: 0, ring: [], bytes: 0, start: pid ? this.startTime(pid) : undefined,
      tmuxName, verified: kind === 'native', exited: false, missing: 0 };
    terminal.onData(data => this.output(session, Buffer.from(data)));
    terminal.onExit(({ exitCode }) => {
      session.exited = true;
      session.info.alive = false;
      this.wipe(session);
      this.stopPollingIfIdle();
      if (this.sessions.get(session.info.id) === session) this.opts.exit?.(session.info.id, exitCode);
    });
    return session;
  }
  async importTmux(tmux: Tmux, tmuxName: string, name: string): Promise<'ok' | 'limit' | 'duplicate' | 'failed' | 'cancelled'> {
    if (this.pending.has(tmuxName) || [...this.sessions.values()].some(s =>
      s.info.alive && s.tmuxName === tmuxName)) return 'duplicate';
    if (this.sessions.size + this.reserved >= 8) return 'limit';
    const generation = this.generation;
    this.reserved++;
    this.tmux = tmux;
    this.pending.set(tmuxName, undefined);
    let session: Session | undefined;
    try {
      if (!await tmux.has(tmuxName)) return 'failed';
      if (generation !== this.generation) return 'cancelled';
      session = this.spawnSession(name, 'tmux', tmux.attachSpec(tmuxName), tmuxName);
      this.pending.set(tmuxName, session);
      // tmux registers a new client shortly after it spawns, so allow a bounded wait.
      // A failed listing or a client on another session is refused at once.
      let clients: Map<number, string> | undefined;
      for (let attempt = 1; ; attempt++) {
        clients = await tmux.clients();
        if (generation !== this.generation) { this.kill(session); return 'cancelled'; }
        if (!clients || session.exited || !session.terminal.pid ||
            clients.has(session.terminal.pid) || attempt === 20) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      if (session.exited || !session.terminal.pid || clients?.get(session.terminal.pid) !== tmuxName) {
        this.kill(session, true); return 'failed';
      }
      session.verified = true;
      this.sessions.set(session.info.id, session);
      // Force tmux to repaint output discarded before the client was verified.
      session.terminal.resize(80, 23);
      session.terminal.resize(80, 24);
      this.startPolling(tmux);
      return 'ok';
    } catch {
      if (session) this.kill(session, true);
      return 'failed';
    } finally {
      if (session && !this.sessions.has(session.info.id)) this.wipe(session);
      this.pending.delete(tmuxName);
      this.reserved--;
    }
  }
  private startPolling(tmux: Tmux) {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      void tmux.clients().then(clients => {
        if (!clients) return;
        for (const session of this.sessions.values()) {
          if (!session.info.alive || !session.tmuxName || !session.terminal.pid) continue;
          if (clients.get(session.terminal.pid) === session.tmuxName) { session.missing = 0; continue; }
          if (++session.missing >= 3) {
            this.close(session.info.id);
            this.opts.exit?.(session.info.id, 1);
          }
        }
      });
    }, 30_000);
    this.pollTimer.unref();
  }
  private stopPollingIfIdle() {
    if (this.pollTimer && ![...this.sessions.values()].some(s => s.info.alive && s.tmuxName)) {
      clearInterval(this.pollTimer); this.pollTimer = undefined;
    }
  }
  private startTime(pid: number) {
    return Promise.resolve(this.opts.startTime ? this.opts.startTime(pid) : processStartTime(pid));
  }
  private kill(s: Session, immediate = false) {
    try { s.terminal.closeMaster?.(); } catch { /* already closed */ }
    const pid = s.terminal.pid, start = s.start;
    const send = async (signal: NodeJS.Signals) => {
      if (!pid || !start) return;
      const original = await start;
      if (!original || s.exited || await this.startTime(pid) !== original || s.exited) return;
      try { (this.opts.signal ?? process.kill)(pid, signal); } catch { /* already exited */ }
    };
    if (immediate) { send('SIGKILL'); return; }
    send('SIGHUP');
    const timer = (this.opts.delay ?? setTimeout)(() => send('SIGKILL'), 3000);
    if (typeof timer === 'object' && timer && 'unref' in timer) (timer as NodeJS.Timeout).unref();
  }
  close(sid: string) { const s = this.sessions.get(sid); if (!s) return false;
    this.sessions.delete(sid); this.stopPollingIfIdle(); this.wipe(s); this.kill(s); return true; }
  rename(sid: string, name: string) { const s = this.sessions.get(sid); if (!s) return false; s.info.name = name; return true; }
  input(sid: string, data: string) { const s = this.sessions.get(sid); if (s?.info.alive) s.terminal.write(data); }
  resize(sid: string, cols: number, rows: number) { const s = this.sessions.get(sid); if (s?.info.alive) { s.terminal.resize(cols, rows); s.info.cols = cols; s.info.rows = rows; } }
  replay(sid: string, lastSeq: number | undefined, send: (seq: number, data: Buffer) => void) {
    const s = this.sessions.get(sid); if (!s) return false;
    for (const entry of s.ring) if (lastSeq === undefined || entry.seq > lastSeq) send(entry.seq, entry.data);
    return true;
  }
  private output(s: Session, data: Buffer) {
    if (!s.info.alive || !s.verified || this.sessions.get(s.info.id) !== s) return;
    for (let off = 0; off < data.length; off += 32768) {
      const e = { seq: ++s.seq, data: Buffer.from(data.subarray(off, off + 32768)) };
      s.ring.push(e); s.bytes += e.data.length;
      const max = this.opts.ringBytes ?? 256 * 1024;
      while (s.bytes > max) { const first = s.ring[0]; const n = Math.min(first.data.length, s.bytes - max);
        first.data.fill(0, 0, n); first.data = first.data.subarray(n); s.bytes -= n; if (!first.data.length) s.ring.shift(); }
      if (s.verified) this.opts.output?.(s.info.id, e.seq, e.data);
    }
  }
  private wipe(s: Session) { for (const e of s.ring) e.data.fill(0); s.ring = []; s.bytes = 0; }
  wipeAll() { this.generation++; for (const s of this.sessions.values()) this.wipe(s); }
  shutdown() { if (this.pollTimer) clearInterval(this.pollTimer); this.pollTimer = undefined; this.wipeAll(); for (const s of this.sessions.values()) this.kill(s); this.sessions.clear(); this.unregisterRegistry(); this.unregisterPanes(); }
}

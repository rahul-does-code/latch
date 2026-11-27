import { LatchServer } from './server.js';
import { enableLid, releaseLid, restoreLid, sleepDisabled, type LidDeps, type LidResult } from './power.js';
import { readServe, watchServe } from './serve.js';
import { bootTime, readState, sameBoot, writeState, type State } from './state.js';
import { describe, undo } from './stop.js';
import { LatchError, originFor, type Tailscale } from './tailscale.js';
import type { Interactive, Run } from './system.js';
import type { Store } from './store.js';

type ServerOptions = ConstructorParameters<typeof LatchServer>[0];

export interface ConnectDeps {
  run: Run; interactive: Interactive; store: Store; tailscale: Tailscale;
  openApp: () => Promise<unknown>;
  print: (line: string) => void;
  notify: ServerOptions['notify'];
  warn?: (message: string) => void;
  createServer?: (options: ServerOptions) => LatchServer;
  checkServe?: (origin: string, port: number) => Promise<{ matches: boolean }>;
  /** Claims the control socket before anything on the Mac is changed. */
  claim?: (connection: Connection) => Promise<void>;
  lid?: Partial<LidDeps>;
}
export interface ConnectOptions { port: number; httpsPort: number; uiDir?: string }

/** A running `latch connect` session. */
export class Connection {
  keep = false;
  origin = '';
  server!: LatchServer;
  private stopping?: Promise<boolean>;
  private stopWatch?: () => void;
  private listeners = new Set<(line: string) => void>();
  private state!: State;
  private finished!: (ok: boolean) => void;
  /** Resolves once the connection has been dropped. */
  readonly closed = new Promise<boolean>(resolve => { this.finished = resolve; });

  private constructor(private deps: ConnectDeps, private options: ConnectOptions) {}

  get lid() { return this.state?.lidChanged === true; }
  get tailscaleWillStop() { return this.state?.tailscaleOwned === true; }
  get dropping() { return !!this.stopping; }

  static async start(deps: ConnectDeps, options: ConnectOptions): Promise<Connection> {
    const connection = new Connection(deps, options);
    try { await connection.open(); }
    catch (error) {
      await connection.drop(line => deps.print(line));
      throw error;
    }
    return connection;
  }

  private save(changes: Partial<State> = {}) {
    Object.assign(this.state, changes);
    writeState(this.deps.store.dir, this.state);
  }

  private async open() {
    const { deps, options } = this;
    const dir = deps.store.dir;
    await deps.claim?.(this);
    const previous = readState(dir);
    if (previous === 'corrupt') deps.print('Warning: ignoring an unreadable ~/.latch/state.json.');
    const old = previous === 'corrupt' ? undefined : previous;
    let lidStale = false;
    if (old?.lidChanged) {
      const lid = { run: deps.run, dir, ...deps.lid };
      if (!await releaseLid(lid)) {
        deps.print('A previous run left sleep disabled. Enter your Mac password to restore it.');
        lidStale = !await restoreLid({ ...lid, interactive: deps.interactive });
        if (lidStale) deps.print('Sleep is still disabled. Run `sudo pmset -a disablesleep 0` when you can.');
      }
    }
    const owned = !!old && old.tailscaleOwned && sameBoot(old);
    const initial: State = { v: 1, bootTime: bootTime(), port: old?.port ?? options.port,
      httpsPort: old?.httpsPort ?? options.httpsPort, tailscaleOwned: owned,
      servePublished: old?.servePublished ?? false, lidChanged: lidStale };
    this.state = initial;
    const { status, turnedOn } = await deps.tailscale.ensureRunning(
      () => this.save({ tailscaleOwned: true }), deps.openApp);
    this.state.tailscaleOwned = owned || turnedOn;
    if (!status.dnsName || !status.magicDns) {
      throw new LatchError('This Mac has no Tailscale MagicDNS name.',
        'Turn on MagicDNS at https://login.tailscale.com/admin/dns, then run `latch connect` again.');
    }
    // A previous run may have published a different port. Remove that entry first.
    if (this.state.servePublished && (this.state.port !== options.port || this.state.httpsPort !== options.httpsPort)) {
      await deps.tailscale.serveOff(status.dnsName, this.state.httpsPort, this.state.port);
      this.state.servePublished = false;
    }
    Object.assign(this.state, { port: options.port, httpsPort: options.httpsPort });
    const plan = await deps.tailscale.plan(status.dnsName, options.httpsPort, options.port);
    if (plan.kind === 'funnel') {
      throw new LatchError('Tailscale Funnel is on, which exposes this Mac to the public internet. Latch will not run.',
        'Turn Funnel off with `tailscale funnel reset`, then run `latch connect` again.');
    }
    if (plan.kind === 'conflict') {
      this.state.servePublished = false;
      throw new LatchError(`Tailscale Serve port ${options.httpsPort} is already in use (${plan.detail}).`,
        'Run `latch connect --https-port 8443` instead. Phones paired on the old address must pair again.');
    }
    this.origin = originFor(status.dnsName, options.httpsPort);
    this.server = (deps.createServer ?? (value => new LatchServer(value)))({
      origin: this.origin, port: options.port, store: deps.store, notify: deps.notify, uiDir: options.uiDir,
      phoneWithdrawn: true, warn: deps.warn,
      disconnectInfo: () => ({ tailscaleWillStop: this.tailscaleWillStop, lid: this.lid }),
      onDisconnect: mode => {
        if (mode === 'keep') {
          this.keepAwake();
          deps.print('A phone asked Latch to keep this Mac awake. To disconnect: Ctrl-C, or `latch stop --drop`.');
        } else {
          deps.print('A phone asked Latch to disconnect.');
          void this.drop(line => deps.print(line));
        }
      } });
    if (!this.server.hasUi) throw new LatchError('The phone app files are missing.', 'Reinstall Latch with ./install.sh.');
    // Bind before publishing, so Serve never points at a port Latch does not hold.
    try { await this.server.listen(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      throw new LatchError(`Port ${options.port} is already in use on this Mac.`, 'Run `latch connect --port 8788`.');
    }
    this.save({ servePublished: true });
    if (plan.kind === 'absent') await deps.tailscale.serveOn(status.dnsName, options.httpsPort, options.port);
    this.server.setPhoneWithdrawn(false);
    const check = deps.checkServe ?? ((origin, port) => readServe(origin, port, [deps.tailscale.binary]));
    this.stopWatch = watchServe(() => check(this.origin, options.port),
      withdrawn => this.server.setPhoneWithdrawn(withdrawn), deps.warn);
  }

  keepAwake() {
    if (this.stopping) return;
    this.keep = true;
    this.server.setKeepAwake(true);
  }

  /** Turns on closed-lid mode, asking for the password on this terminal. */
  async enableLid(): Promise<LidResult> {
    if (this.stopping) return 'failed';
    if (this.lid) return 'enabled';
    const result = await enableLid({ run: this.deps.run, dir: this.deps.store.dir, interactive: this.deps.interactive,
      pid: process.pid, beforeChange: () => this.save({ lidChanged: true }), ...this.deps.lid });
    // A drop during the password prompt has already cleaned up; do not write the state back.
    if (this.stopping) return 'failed';
    if (result !== 'enabled') this.save({ lidChanged: false });
    return result;
  }

  /** Records closed-lid mode that `latch stop` enabled from another terminal. */
  async lidEnabled(): Promise<boolean> {
    if (this.stopping || await sleepDisabled(this.deps.run) !== 1) return false;
    this.save({ lidChanged: true });
    return true;
  }

  drop(report: (line: string) => void = () => {}): Promise<boolean> {
    this.listeners.add(report);
    this.stopping ??= this.teardown();
    return this.stopping;
  }

  private async teardown(): Promise<boolean> {
    const report = (line: string) => { for (const listener of this.listeners) listener(line); };
    let ok = true;
    try {
      this.stopWatch?.();
      this.server?.closePairing();
      await this.server?.announceClosing('drop');
      const close = async () => { await this.server?.close(); };
      if (this.state) {
        ok = await undo(this.state, { dir: this.deps.store.dir, run: this.deps.run, tailscale: this.deps.tailscale,
          report, between: close, lid: this.deps.lid });
      } else await close();
    } catch (error) { ok = false; report(describe(error)); }
    this.finished(ok);
    return ok;
  }
}

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { checkServe, hasFunnel, TAILSCALE_CANDIDATES } from './serve.js';
import { delay, type Run } from './system.js';

export interface TailscaleStatus { backend: string; dnsName: string; magicDns: boolean; httpsEnabled: boolean }
export type ServePlan = { kind: 'absent' } | { kind: 'ours' } | { kind: 'funnel' } | { kind: 'conflict'; detail: string };

/** A failure the user can act on. `fix` says what to do. */
export class LatchError extends Error {
  constructor(message: string, readonly fix?: string) { super(message); }
}

export function findTailscale(candidates = TAILSCALE_CANDIDATES, exists: (path: string) => boolean = existsSync) {
  return candidates.find(path => path.startsWith('/') && exists(path));
}

/** The complete list of Tailscale commands Latch may run. Funnel and `serve reset` are deliberately absent. */
export const argv = {
  status: () => ['status', '--json'],
  serveStatus: () => ['serve', 'status', '--json'],
  serveOn: (httpsPort: number, port: number) => ['serve', '--bg', `--https=${httpsPort}`, `http://127.0.0.1:${port}`],
  serveOff: (httpsPort: number) => ['serve', `--https=${httpsPort}`, 'off'],
  up: () => ['up'],
  down: () => ['down'],
};

export function originFor(dnsName: string, httpsPort: number): string {
  return `https://${dnsName.toLowerCase()}${httpsPort === 443 ? '' : `:${httpsPort}`}`;
}

export function planServe(serve: unknown, dnsName: string, httpsPort: number, port: number): ServePlan {
  if (hasFunnel(serve)) return { kind: 'funnel' };
  const configs: any[] = [serve, ...Object.values((serve as any)?.Foreground ?? {}), ...Object.values((serve as any)?.Services ?? {})];
  const uses = (config: any) => !!config?.TCP?.[String(httpsPort)] ||
    Object.keys(config?.Web ?? {}).some(key => key.endsWith(`:${httpsPort}`));
  if (!configs.some(uses)) return { kind: 'absent' };
  const status = { Self: { DNSName: `${dnsName}.` } };
  if (!configs.slice(1).some(uses) && checkServe(status, serve, originFor(dnsName, httpsPort), port)) return { kind: 'ours' };
  const targets = configs.flatMap(config => Object.entries(config?.Web ?? {})
    .filter(([key]) => key.endsWith(`:${httpsPort}`))
    .flatMap(([, web]: [string, any]) => Object.entries(web?.Handlers ?? {})
      .map(([path, handler]: [string, any]) => `${path} -> ${handler?.Proxy ?? handler?.Path ?? 'a text response'}`)));
  return { kind: 'conflict', detail: targets.join(', ') || 'a TCP forward or foreground session' };
}

export class Tailscale {
  constructor(private run: Run, readonly binary: string,
    private pause: (ms: number) => Promise<void> = delay) {}

  private exec(args: string[], timeoutMs = 5000) {
    // The macOS Tailscale CLI refuses to start without TERM and LANG.
    return this.run(this.binary, args, { timeoutMs, env: { PATH: '/usr/bin:/bin', HOME: homedir(),
      LANG: 'en_US.UTF-8', TERM: 'xterm-256color' } });
  }

  private async json(args: string[]): Promise<any> {
    const result = await this.exec(args);
    if (result.code !== 0) throw new LatchError(`Tailscale did not answer \`tailscale ${args.join(' ')}\`.`,
      'Open the Tailscale app, make sure it is signed in, then try again.');
    try { return JSON.parse(result.stdout.trim() || '{}'); }
    catch { throw new LatchError('Tailscale returned output Latch could not read.', 'Update Tailscale, then try again.'); }
  }

  async status(): Promise<TailscaleStatus> {
    const value = await this.json(argv.status());
    return {
      backend: String(value?.BackendState ?? 'Unknown'),
      dnsName: String(value?.Self?.DNSName ?? '').replace(/\.$/, '').toLowerCase(),
      magicDns: value?.CurrentTailnet?.MagicDNSEnabled !== false,
      httpsEnabled: Array.isArray(value?.CertDomains) && value.CertDomains.length > 0,
    };
  }

  async plan(dnsName: string, httpsPort: number, port: number): Promise<ServePlan> {
    return planServe(await this.json(argv.serveStatus()), dnsName, httpsPort, port);
  }

  /**
   * Brings Tailscale online if it is stopped. `beforeUp` runs before the change so the intent is
   * recorded even if Latch dies midway. Latch never drives a login.
   */
  async ensureRunning(beforeUp: () => void, openApp: () => Promise<unknown>, attempts = 40):
    Promise<{ status: TailscaleStatus; turnedOn: boolean }> {
    let status: TailscaleStatus;
    try { status = await this.status(); }
    catch {
      await openApp();
      status = await this.poll(attempts, () => true);
    }
    if (status.backend === 'Starting') status = await this.poll(attempts, value => value.backend !== 'Starting');
    if (status.backend === 'Running') return { status, turnedOn: false };
    if (status.backend === 'NeedsLogin' || status.backend === 'NoState') {
      throw new LatchError('Tailscale is not signed in on this Mac.',
        'Open the Tailscale app, sign in with the same account as your phone, then run `latch connect` again.');
    }
    if (status.backend === 'NeedsMachineAuth') {
      throw new LatchError('This Mac is waiting for approval in your tailnet.',
        'Approve it at https://login.tailscale.com/admin/machines, then run `latch connect` again.');
    }
    if (status.backend !== 'Stopped') throw new LatchError(`Tailscale is in an unexpected state: ${status.backend}.`,
      'Open the Tailscale app and connect, then run `latch connect` again.');
    beforeUp();
    const result = await this.exec(argv.up(), 30_000);
    if (result.code !== 0) throw new LatchError(`Tailscale could not connect. ${result.stderr.trim()}`.trim(),
      'Connect from the Tailscale app, then run `latch connect` again.');
    return { status: await this.poll(attempts, value => value.backend === 'Running'), turnedOn: true };
  }

  private async poll(attempts: number, done: (status: TailscaleStatus) => boolean): Promise<TailscaleStatus> {
    for (let i = 0; i < attempts; i++) {
      try { const status = await this.status(); if (done(status)) return status; } catch { /* still starting */ }
      await this.pause(500);
    }
    throw new LatchError('Tailscale did not become ready in time.', 'Open the Tailscale app, connect, then try again.');
  }

  async serveOn(dnsName: string, httpsPort: number, port: number): Promise<void> {
    const result = await this.exec(argv.serveOn(httpsPort, port), 20_000);
    const output = `${result.stdout}\n${result.stderr}`;
    if (result.code !== 0) {
      const link = /https:\/\/login\.tailscale\.com\/\S+/.exec(output)?.[0];
      if (link || result.timedOut) throw new LatchError('HTTPS Serve is not enabled for your tailnet yet.',
        `Enable it at ${link ?? 'https://login.tailscale.com/admin/dns (MagicDNS and HTTPS Certificates)'} then run \`latch connect\` again.`);
      if (/access denied|permission/i.test(output)) throw new LatchError('Tailscale refused to change Serve for this user.',
        'Run `sudo tailscale set --operator=$USER` once, then run `latch connect` again.');
      throw new LatchError(`Tailscale could not publish Latch. ${result.stderr.trim()}`.trim(),
        `Run \`tailscale ${argv.serveOn(httpsPort, port).join(' ')}\` to see why.`);
    }
    if ((await this.plan(dnsName, httpsPort, port)).kind !== 'ours') {
      throw new LatchError('Tailscale Serve does not match what Latch asked for.', 'Check `tailscale serve status`.');
    }
  }

  /** Removes the Serve entry only while it is exactly Latch's. */
  async serveOff(dnsName: string, httpsPort: number, port: number): Promise<'removed' | 'absent' | 'kept'> {
    const before = await this.plan(dnsName, httpsPort, port);
    if (before.kind === 'absent') return 'absent';
    if (before.kind !== 'ours') return 'kept';
    const result = await this.exec(argv.serveOff(httpsPort), 10_000);
    if (result.code !== 0 || (await this.plan(dnsName, httpsPort, port)).kind === 'ours') {
      throw new LatchError('Latch could not remove its Tailscale Serve entry.',
        `Run \`tailscale ${argv.serveOff(httpsPort).join(' ')}\`.`);
    }
    return 'removed';
  }

  async down(): Promise<void> {
    const result = await this.exec(argv.down(), 15_000);
    if (result.code !== 0) throw new LatchError(`Tailscale stayed connected. ${result.stderr.trim()}`.trim(),
      'Disconnect from the Tailscale app if you want it off.');
  }
}

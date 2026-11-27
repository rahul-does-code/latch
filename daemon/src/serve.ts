import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';

export function hasFunnel(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, item]) =>
    (key === 'Funnel' && item === true) ||
    (key === 'AllowFunnel' && (!item || typeof item !== 'object' || Array.isArray(item) ||
      Object.values(item).some(v => typeof v !== 'boolean' || v))) || hasFunnel(item));
}

export function checkServe(status: unknown, serve: unknown, origin: string, port: number): boolean {
  try {
    const url = new URL(origin);
    const dns = (status as any).Self.DNSName;
    if (typeof dns !== 'string' || dns.replace(/\.$/, '').toLowerCase() !==
        url.hostname.toLowerCase() || hasFunnel(serve)) return false;
    const originPort = url.port || '443';
    const web = (serve as any).Web[`${dns.replace(/\.$/, '')}:${originPort}`];
    const handlers = web.Handlers;
    const root = handlers['/'];
    const tcp = (serve as any).TCP[originPort];
    return Object.keys(handlers).length === 1 && Object.keys(root).length === 1 &&
      root.Proxy === `http://127.0.0.1:${port}` && Object.keys(tcp).length === 1 &&
      tcp.HTTPS === true;
  } catch {
    return false;
  }
}

export const TAILSCALE_CANDIDATES = [
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale',
];

export async function readServe(origin: string, port: number, candidates = TAILSCALE_CANDIDATES) {
  const binary = candidates.find(path => path.startsWith('/') && existsSync(path));
  if (!binary) return { verified: false, matches: false, funnel: false };
  const read = (args: string[]) => new Promise<unknown>((resolve, reject) => {
    // The macOS Tailscale CLI refuses to start ("GUI failed to start") without TERM and LANG.
    execFile(binary, args, { env: { PATH: '/usr/bin:/bin', HOME: homedir(),
      LANG: 'en_US.UTF-8', TERM: 'xterm-256color' },
      timeout: 2000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) { reject(error); return; }
      try { resolve(JSON.parse(String(stdout))); } catch (e) { reject(e); }
    });
  });
  try {
    const status = await read(['status', '--json']);
    const serve = await read(['serve', 'status', '--json']);
    return { verified: true, matches: checkServe(status, serve, origin, port), funnel: hasFunnel(serve) };
  } catch {
    return { verified: false, matches: false, funnel: false };
  }
}

export function serveCommand(port: number): string {
  return `tailscale serve --bg --https=443 http://127.0.0.1:${port}`;
}

export const SERVE_WARNING = 'Warning: Tailscale Serve is unsafe; phone connections closed.';

export function watchServe(check: () => Promise<{ matches: boolean }>,
  transition: (withdrawn: boolean) => void,
  warn: (message: string) => void = console.error,
  schedule: (fn: () => void, ms: number) => NodeJS.Timeout = setInterval,
  cancel: (timer: NodeJS.Timeout) => void = clearInterval,
  initiallyWithdrawn = false): () => void {
  let checking = false;
  let stopped = false;
  let withdrawn = initiallyWithdrawn;
  const timer = schedule(() => {
    if (checking || stopped) return;
    checking = true;
    void Promise.resolve().then(check).catch(() => ({ matches: false })).then(status => {
      const next = !status.matches;
      if (!stopped && next !== withdrawn) {
        withdrawn = next;
        transition(next);
        warn(next ? SERVE_WARNING : 'Tailscale Serve verified; phone connections restored.');
      }
    }).finally(() => { checking = false; });
  }, 30_000);
  timer.unref?.();
  return () => { stopped = true; cancel(timer); };
}

export function adminTerminalAllowed(isTTY: boolean | undefined, env: NodeJS.ProcessEnv): boolean {
  return !!isTTY && !env.LATCH_SERVED_PTY && !env.TMUX && !env.STY;
}

export function openUpPairing(eligible: boolean, isTTY: boolean | undefined, env: NodeJS.ProcessEnv,
  verify: () => boolean, open: () => void): void {
  if (eligible && adminTerminalAllowed(isTTY, env) && verify()) open();
}

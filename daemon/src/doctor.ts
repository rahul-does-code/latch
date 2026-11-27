import { accessSync, constants, existsSync, lstatSync } from 'node:fs';
import { createServer } from 'node:net';
import { delimiter, join } from 'node:path';
import * as pty from 'node-pty';
import { ensureSpawnHelper } from './pty.js';
import { adminTerminalAllowed } from './serve.js';
import { readState } from './state.js';
import { sleepDisabled } from './power.js';
import { findTmuxBinary } from './tmux.js';
import { describe } from './stop.js';
import { originFor, type Tailscale } from './tailscale.js';
import type { Run } from './system.js';

export interface Check { id: string; level: 'ok' | 'warn' | 'fail'; message: string; fix?: string }
export interface DoctorDeps {
  platform: NodeJS.Platform; uid: number | undefined; nodeVersion: string; env: NodeJS.ProcessEnv;
  isTTY: boolean; home: string; dir: string; run: Run; tailscale: Tailscale | undefined;
  uiDir: string | undefined; daemonRunning: boolean; port: number; httpsPort: number;
  canSpawn?: () => Promise<boolean>;
}

/** Whether Latch can start a shell, after repairing node-pty's helper if needed. */
export async function canSpawnShell(): Promise<boolean> {
  try {
    ensureSpawnHelper();
    return await new Promise(resolve => {
      const child = pty.spawn('/bin/sh', ['-c', 'exit 0'], { cols: 80, rows: 24, cwd: '/', env: { PATH: '/usr/bin:/bin' } });
      const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve(false); }, 3000);
      child.onExit(({ exitCode }) => { clearTimeout(timer); resolve(exitCode === 0); });
    });
  } catch { return false; }
}

export function portFree(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

export async function doctor(deps: DoctorDeps): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (id: string, level: Check['level'], message: string, fix?: string) => checks.push({ id, level, message, ...(fix ? { fix } : {}) });

  if (deps.platform !== 'darwin') add('macos', 'fail', 'Latch runs on macOS only.');
  else add('macos', 'ok', 'Running on macOS.');
  if (deps.uid === 0) add('user', 'fail', 'You are running as root.', 'Run Latch as your normal user, without sudo.');
  if (Number(deps.nodeVersion.split('.')[0]) < 22) add('node', 'fail', `Node.js ${deps.nodeVersion} is too old.`, 'Install Node.js 22 or newer from https://nodejs.org.');
  else add('node', 'ok', `Node.js ${deps.nodeVersion}.`);
  if (await (deps.canSpawn ?? canSpawnShell)()) add('shell', 'ok', 'Latch can start a shell.');
  else add('shell', 'fail', 'Latch cannot start a shell.', 'Reinstall with ./install.sh. If it persists, run `xcode-select --install` and reinstall.');
  if (deps.uiDir && existsSync(join(deps.uiDir, 'index.html'))) add('app', 'ok', 'The phone app is installed.');
  else add('app', 'fail', 'The phone app files are missing.', 'Reinstall with ./install.sh.');

  let serveOurs = false;
  if (!deps.tailscale) {
    add('tailscale', 'fail', 'Tailscale is not installed.', 'Install it from https://tailscale.com/download and sign in.');
  } else {
    try {
      const status = await deps.tailscale.status();
      if (status.backend === 'Running') add('tailscale', 'ok', 'Tailscale is connected.');
      else if (status.backend === 'Stopped') add('tailscale', 'warn', 'Tailscale is off. `latch connect` will turn it on, and off again when you disconnect.');
      else add('tailscale', 'fail', `Tailscale is not ready (${status.backend}).`, 'Open the Tailscale app and sign in.');
      if (!status.dnsName || !status.magicDns) add('dns', 'fail', 'This Mac has no MagicDNS name.', 'Turn on MagicDNS at https://login.tailscale.com/admin/dns.');
      else add('dns', 'ok', `Your phone will open ${originFor(status.dnsName, deps.httpsPort)}.`);
      if (status.backend === 'Running') {
        if (!status.httpsEnabled) add('https', 'fail', 'HTTPS certificates are off for your tailnet.', 'Enable HTTPS Certificates at https://login.tailscale.com/admin/dns.');
        else add('https', 'ok', 'HTTPS certificates are enabled.');
        const plan = await deps.tailscale.plan(status.dnsName, deps.httpsPort, deps.port);
        serveOurs = plan.kind === 'ours';
        if (plan.kind === 'funnel') add('serve', 'fail', 'Tailscale Funnel is on, which exposes this Mac to the internet.', 'Run `tailscale funnel reset`.');
        else if (plan.kind === 'conflict') add('serve', 'fail', `HTTPS port ${deps.httpsPort} is used by something else (${plan.detail}).`, 'Use `latch connect --https-port 8443`.');
        else add('serve', 'ok', serveOurs ? 'Tailscale Serve points at Latch.' : 'Tailscale Serve is free for Latch.');
      }
    } catch (error) { add('tailscale', 'fail', describe(error)); }
  }

  if (deps.daemonRunning) add('port', 'ok', 'Latch is running.');
  else if (await portFree(deps.port)) add('port', 'ok', `Port ${deps.port} is free.`);
  else add('port', 'fail', `Port ${deps.port} is used by another program.`, 'Use `latch connect --port 8788`.');

  for (const [path, mode] of [[deps.dir, 0o700], [join(deps.dir, 'devices.json'), 0o600]] as const) {
    try {
      const info = lstatSync(path);
      if (info.isSymbolicLink() || (info.mode & 0o7777) !== mode) add('files', 'fail', `${path} has unsafe permissions.`, `Run \`chmod ${mode.toString(8)} ${path}\`, and check it is not a link.`);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') add('files', 'fail', `Cannot inspect ${path}.`); }
  }

  const state = readState(deps.dir);
  if (state && !deps.daemonRunning) add('leftover', 'warn', 'The last run did not finish cleaning up.', 'Run `latch stop`.');
  const sleep = await sleepDisabled(deps.run);
  if (sleep === 1) add('sleep', 'warn', 'Sleep is disabled on this Mac, so it stays awake with the lid closed.',
    state && state !== 'corrupt' && state.lidChanged ? 'Latch turned this on. `latch stop --drop` restores it.' :
      'Latch did not turn this on. To restore sleep: `sudo pmset -a disablesleep 0`.');
  if (existsSync(join(deps.home, 'Library', 'LaunchAgents', 'com.latch.daemon.plist'))) {
    add('agent', 'warn', 'A Latch startup agent is installed and can conflict with `latch connect`.', 'Run `latch uninstall-agent`.');
  }
  const copies = [...new Set((deps.env.PATH ?? '').split(delimiter).filter(Boolean).map(dir => join(dir, 'latch')))]
    .filter(path => { try { accessSync(path, constants.X_OK); return true; } catch { return false; } });
  if (copies.length > 1) add('path', 'warn', `More than one \`latch\` is on your PATH: ${copies.join(', ')}.`, 'Remove the ones you do not use.');
  if (!adminTerminalAllowed(deps.isTTY, deps.env)) add('terminal', 'warn', 'This window cannot show a pairing code.', 'Run `latch connect` in Terminal, outside tmux and screen.');
  add('tmux', 'ok', findTmuxBinary(deps.env.PATH) ? 'tmux found; you can import its sessions.' : 'tmux not installed (optional).');
  return checks;
}

export function formatChecks(checks: Check[]): string {
  const mark = { ok: '✓', warn: '!', fail: '✗' };
  const lines = checks.map(check => `${mark[check.level]} ${check.message}${check.fix ? `\n    Fix: ${check.fix}` : ''}`);
  const failed = checks.filter(check => check.level === 'fail').length;
  lines.push('', failed ? `${failed} problem${failed === 1 ? '' : 's'} to fix before \`latch connect\` will work.` : 'Ready. Run `latch connect`.');
  return lines.join('\n');
}

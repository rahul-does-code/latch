import { closeSync, existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import { pairingTerminalSafe } from './pairing-terminal.js';
import { clearStaleControlSocket } from './control-socket.js';
import { bundledUiDir, LatchServer } from './server.js';
import { canSpawnShell, doctor, formatChecks } from './doctor.js';
import { homedir } from 'node:os';
import { home, Store } from './store.js';
import { createNotifier } from './notify.js';
import { adminTerminalAllowed } from './serve.js';
import { isAdminTty } from './pty-registry.js';
import { captureAdminTty } from './admin-tty.js';
import { AdminTerminal } from './terminal-write.js';
import { displayPairing } from './pairing-display.js';
import { controlRequest, controlServer, listenControl, notRunning } from './control.js';
import { Connection, type ConnectDeps } from './connect.js';
import { askChoice, confirm, menuText, readKey, type Choice } from './menu.js';
import { SessionMenu } from './session-menu.js';
import { enableLid, LID_WARNING, releaseLid, restoreLid, type LidResult } from './power.js';
import { clearState, readState } from './state.js';
import { describe, undo } from './stop.js';
import { MAX_LINK_MINUTES, readSettings, validLevel, validLinkMinutes, writeSettings, type Settings } from './settings.js';
import { findTailscale, LatchError, Tailscale } from './tailscale.js';
import { systemInteractive, systemRun, type Interactive, type Run } from './system.js';

/** Everything `connect` and `stop` touch outside Latch. Tests supply stand-ins. */
export interface System {
  platform: NodeJS.Platform; run: Run; interactive: Interactive;
  tailscale: () => Tailscale | undefined;
  overrides?: Partial<ConnectDeps>;
  uiDir?: string;
  canSpawn?: () => Promise<boolean>;
}
export const realSystem = (): System => ({
  platform: process.platform, run: systemRun, interactive: systemInteractive,
  tailscale: () => { const binary = findTailscale(); return binary ? new Tailscale(systemRun, binary) : undefined; },
});

export const version = (): string =>
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const HELP = `Latch: a terminal for your Mac, on your phone, over Tailscale.

  latch connect          Start Latch. Shows a QR code the first time. Ctrl-C to stop.
      --pair             Show a new QR code even if a phone is already paired
      --lid-closed       Stay awake with the lid closed (uses more battery)
      --port N           Local port (default 8787)
      --https-port N     Tailscale HTTPS port (default 443)
  latch stop             Choose to keep the Mac awake or disconnect
      --keep             Keep awake and reachable
      --lid-closed       With --keep: also with the lid closed
      --drop             Disconnect and quit
  latch status           Show whether Latch is running
  latch doctor           Check this Mac and explain how to fix problems
  latch open <file>      Show an image, PDF or text file on your phone
  latch shell-hook       Print the zsh setup that makes \`open <file>\` do that
  latch settings         See or change the file link time and notifications
  latch pair             Show a QR code to pair another phone
  latch devices          List paired phones
  latch revoke <id>      Remove a phone (--all removes every phone)
  latch --version

Advanced: start, up, install-agent, uninstall-agent (see docs/SETUP.md).`;

export const say = (line: string) => { process.stdout.write(`${line}\n`); };

export function flags(args: string[], known: Record<string, 'value' | 'switch'>) {
  const found: Record<string, string> = {};
  while (args.length) {
    const flag = args.shift()!;
    if (!Object.hasOwn(known, flag)) throw new Error(`Unknown option ${flag}. Run \`latch help\`.`);
    if (known[flag] === 'switch') { found[flag] = 'true'; continue; }
    const value = args.shift();
    if (!value) throw new Error(`${flag} needs a value`);
    found[flag] = value;
  }
  return found;
}
export function portFlag(value: string | undefined, fallback: number, minimum = 1024): number {
  if (value === undefined) return fallback;
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < minimum || port > 65535) throw new Error(`Invalid port ${value}`);
  return port;
}

/** The terminal that may show pairing credentials, if this one qualifies. */
export async function adminTerminal() {
  let fd: number | undefined;
  if (adminTerminalAllowed(process.stdout.isTTY, process.env)) {
    fd = captureAdminTty();
    if (fd !== undefined && !await pairingTerminalSafe(fd)) { closeSync(fd); fd = undefined; }
  }
  const terminal = fd === undefined ? undefined : new AdminTerminal(fd);
  const warn = (message: string) => { if (terminal && !terminal.gone) void terminal.send(`${message}\n`); else console.error(message); };
  return { fd, terminal, warn };
}
/** `menu` is present when this terminal reads keys, so the code can be dismissed. */
export async function showPairing(admin: { fd?: number; terminal?: AdminTerminal }, origin: string, server: LatchServer,
  menu?: { changed: () => void }): Promise<string | undefined> {
  try {
    if (admin.fd === undefined || !admin.terminal || admin.terminal.gone || !await isAdminTty(admin.fd) ||
        !await pairingTerminalSafe(admin.fd)) throw new Error('No admin TTY');
    const ok = await displayPairing(admin.terminal, origin, process.stdout,
      onEnd => server.openPairing(() => { onEnd(); menu?.changed(); }), () => server.closePairing(),
      menu && 'Press any key to go back.');
    menu?.changed();
    return ok ? undefined : 'Pairing display unavailable';
  } catch { server.closePairing(); return 'Admin TTY unavailable'; }
}

function lidMessage(result: LidResult): string {
  return {
    enabled: 'Closed-lid mode is on. You can close the lid.',
    already: 'Sleep is already disabled on this Mac, so Latch changed nothing. It will leave that setting as it is.',
    declined: 'Closed-lid mode was not turned on (no password accepted). Leave the lid open.',
    failed: 'Closed-lid mode could not be turned on. Leave the lid open.',
  }[result];
}

export async function running(socketPath: string): Promise<any | undefined> {
  try { return await controlRequest(socketPath, { command: 'status' }); }
  catch (error) { if (notRunning(error)) return undefined; throw error; }
}

export function printStatus(status: any) {
  if (status.kind !== 'connect') { say(`A Latch daemon is running (pid ${status.pid}), started with \`latch start\` or \`latch up\`.`); return; }
  say(`Latch is running (pid ${status.pid}).
  Address:     ${status.origin}
  Phones now:  ${status.phones}
  Keep awake:  ${status.keep ? 'on' : 'only while a phone is connected'}
  Closed lid:  ${status.lid ? 'on' : 'off'}
  New pairing: ${status.pairingAvailable ? 'press p in the window running Latch, or run `latch pair`' : 'needs a restart (the window that started Latch is closed)'}`);
}

/** Asks the running daemon to send a file to the phone, through its private control socket. */
export async function openCommand(dir: string, args: string[], env: NodeJS.ProcessEnv = process.env,
  print: (line: string) => void = say): Promise<void> {
  if (args[0] === '--') args = args.slice(1);
  else if (args[0]?.startsWith('-')) throw new Error('Usage: latch open <file>');
  if (args.length !== 1 || !args[0]) throw new Error('Usage: latch open <file>');
  const session = /^[0-9a-f]{32}$/.test(env.LATCH_SESSION ?? '') ? env.LATCH_SESSION : undefined;
  let result;
  try {
    result = await controlRequest(join(dir, 'control.sock'),
      { command: 'open', path: resolvePath(args[0]), ...(session ? { session } : {}) }, undefined, 20_000);
  } catch (error) {
    if (notRunning(error)) throw new Error('Latch is not running. Start it with `latch connect`.');
    if ((error as Error).message === 'Invalid command') {
      throw new Error('The running Latch is an older version. Run `latch stop --drop`, then `latch connect`.');
    }
    throw error;
  }
  const lasts = result.minutes === 'unlimited' ? 'until it is used or Latch stops' : `for ${minutesText(result.minutes)}`;
  print(result.connected ? `Sent ${result.name} to your phone. The link works once, ${lasts}.` :
    `Your phone is not connected. ${result.name} opens when it reconnects. The link works once, ${lasts}.`);
}

const minutesText = (minutes: number) => `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
const linkText = (value: Settings['linkMinutes']) => value === 'unlimited' ? 'unlimited' : minutesText(value);

export function settingsCommand(dir: string, args: string[], print: (line: string) => void = say): void {
  const settings = readSettings(dir);
  const usage = () => new Error(`Usage: latch settings
       latch settings link-time <1-${MAX_LINK_MINUTES} minutes | unlimited>
       latch settings notifications <quiet | all | off>`);
  if (!args.length) {
    print(`link-time      ${linkText(settings.linkMinutes)}
  How long a file link from \`latch open\` stays good if the phone has not used it.
  2 minutes is recommended. Each link works once, only for your phone.
notifications  ${settings.notifications}
  quiet: pairing, a phone returning after 30 minutes, files, keep awake and disconnect
  all:   every action    off: pairing only

Change with: latch settings link-time <minutes|unlimited>
             latch settings notifications <quiet|all|off>`);
    return;
  }
  const [name, value, ...rest] = args;
  if (rest.length || value === undefined) throw usage();
  if (name === 'link-time') {
    const minutes = value === 'unlimited' ? value : /^\d+$/.test(value) ? Number(value) : undefined;
    if (!validLinkMinutes(minutes)) throw usage();
    writeSettings(dir, { ...settings, linkMinutes: minutes });
    print(`link-time is now ${linkText(minutes)}.`);
  } else if (name === 'notifications') {
    if (!validLevel(value)) throw usage();
    writeSettings(dir, { ...settings, notifications: value });
    print(`notifications are now ${value}.`);
  } else throw usage();
}

export async function stopCommand(dir: string, args: string[], system: System = realSystem()): Promise<void> {
  const options = flags(args, { '--keep': 'switch', '--drop': 'switch', '--lid-closed': 'switch' });
  if (options['--keep'] && options['--drop']) throw new Error('Choose --keep or --drop, not both');
  if (options['--lid-closed'] && !options['--keep']) throw new Error('Use --lid-closed together with --keep');
  if (options['--lid-closed'] && process.env.LATCH_SERVED_PTY) {
    throw new Error('Closed-lid mode can only be turned on at the Mac itself, not from a phone.');
  }
  const socketPath = join(dir, 'control.sock');
  const status = await running(socketPath);
  if (!status) {
    const state = readState(dir);
    if (!state) { say('Latch is not running.'); return; }
    if (state === 'corrupt') { clearState(dir); say('Latch is not running. Removed an unreadable state file.'); return; }
    say('Latch is not running. Undoing what the last run left behind.');
    let ok = await undo(state, { dir, run: system.run, tailscale: system.tailscale(), report: say });
    const left = readState(dir);
    if (!ok && left && left !== 'corrupt' && left.lidChanged && process.stdin.isTTY &&
        await restoreLid({ run: system.run, dir, interactive: system.interactive })) {
      say('Restored normal sleep.');
      ok = await undo({ ...left, lidChanged: false }, { dir, run: system.run, tailscale: system.tailscale(), report: say });
    }
    if (!ok) process.exitCode = 1;
    return;
  }
  if (status.kind !== 'connect') throw new Error('This daemon was started with `latch start`. Stop it with Ctrl-C, or run `latch uninstall-agent`.');
  let choice: Choice | undefined = options['--drop'] ? 'drop' : options['--lid-closed'] ? 'lid' : options['--keep'] ? 'keep' : undefined;
  if (!choice) {
    if (!process.stdin.isTTY) throw new Error('Say how to stop: `latch stop --keep` or `latch stop --drop`');
    choice = await askChoice(process.stdin, text => process.stdout.write(text),
      menuText(status.tailscaleWillStop, status.lid), status.lid);
    say('');
  }
  if (choice === 'drop') {
    const result = await controlRequest(socketPath, { command: 'stop', mode: 'drop' }, say, 90_000);
    say(result.ok ? 'Latch is disconnected.' : 'Latch stopped, but some changes remain. Run `latch stop` again.');
    if (!result.ok) process.exitCode = 1;
  } else if (choice === 'keep' || choice === 'lid') {
    await controlRequest(socketPath, { command: 'stop', mode: 'keep' });
    say('This Mac will stay awake and reachable. Run `latch stop --drop` when you are done.');
    if (choice === 'lid' && !status.lid) {
      if (!process.stdin.isTTY) throw new Error('Closed-lid mode needs a terminal for your password');
      say(LID_WARNING);
      if (await confirm(process.stdin, text => process.stdout.write(text), 'Turn it on?')) {
        say('');
        const result = await enableLid({ run: system.run, dir, interactive: system.interactive, pid: status.pid });
        if (result === 'enabled') {
          const recorded = await controlRequest(socketPath, { command: 'lid' });
          if (!recorded.lid) { await releaseLid({ run: system.run, dir }); say('Closed-lid mode could not be recorded, so it was turned off.'); return; }
        }
        say(lidMessage(result));
      } else say('\nClosed-lid mode left off. Leave the lid open.');
    } else if (!status.lid) say('Leave the lid open: closing it puts the Mac to sleep.');
  } else say('Latch keeps running.');
}

export async function doctorCommand(args: string[], system: System = realSystem()): Promise<void> {
  const options = flags(args, { '--json': 'switch', '--port': 'value', '--https-port': 'value' });
  const dir = home();
  let daemonRunning = false;
  try { daemonRunning = !!await running(join(dir, 'control.sock')); } catch { /* reported by the file checks */ }
  const checks = await doctor({ platform: system.platform, uid: process.getuid?.(), nodeVersion: process.versions.node,
    env: process.env, isTTY: !!process.stdout.isTTY, home: homedir(), dir, run: system.run, tailscale: system.tailscale(),
    uiDir: system.uiDir ?? bundledUiDir(), daemonRunning, port: portFlag(options['--port'], 8787),
    httpsPort: portFlag(options['--https-port'], 443, 1), canSpawn: system.canSpawn });
  say(options['--json'] ? JSON.stringify(checks, null, 2) : formatChecks(checks));
  if (checks.some(check => check.level === 'fail')) process.exitCode = 1;
}

export async function connectCommand(args: string[], system: System = realSystem()): Promise<void> {
  const options = flags(args, { '--port': 'value', '--https-port': 'value', '--pair': 'switch', '--lid-closed': 'switch' });
  const port = portFlag(options['--port'], 8787);
  const httpsPort = portFlag(options['--https-port'], 443, 1);
  if (system.platform !== 'darwin') throw new Error('Latch runs on macOS only');
  if (process.env.LATCH_SERVED_PTY) throw new Error('This terminal is served by Latch. Run `latch connect` on the Mac itself.');
  const dir = home();
  let store = new Store(dir);
  const socketPath = join(store.dir, 'control.sock');
  const status = await running(socketPath);
  if (status) {
    printStatus(status);
    if (status.kind !== 'connect' || !process.stdin.isTTY) return;
    process.stdout.write('\nPress p to pair a phone, s to stop, or any other key to leave it running: ');
    const key = (await readKey(process.stdin))?.toLowerCase();
    say('');
    if (key === 's') return stopCommand(dir, [], system);
    if (key !== 'p') return;
    if (status.pairingAvailable) {
      await controlRequest(socketPath, { command: 'pair' });
      say('Look at the window where Latch is running.');
      return;
    }
    if (!await confirm(process.stdin, text => process.stdout.write(text),
      'Pairing needs a restart, which ends the shells Latch is running. Restart?')) return;
    say('');
    await controlRequest(socketPath, { command: 'stop', mode: 'drop' }, say, 90_000);
    for (let i = 0; i < 50 && existsSync(socketPath); i++) await new Promise(resolve => setTimeout(resolve, 100));
    options['--pair'] = 'true';
    store = new Store(dir);
  }
  if (!await (system.canSpawn ?? canSpawnShell)()) {
    throw new LatchError('Latch cannot start a shell on this Mac.', 'Run `latch doctor`.');
  }
  const tailscale = system.tailscale();
  if (!tailscale) throw new LatchError('Tailscale is not installed.',
    'Install it from https://tailscale.com/download, sign in, then run `latch connect` again.');
  const admin = await adminTerminal();
  const pairNow = !!options['--pair'] || store.list().length === 0;
  if (pairNow && !admin.terminal) throw new LatchError('Latch cannot show a pairing code in this window.',
    'Run `latch connect` in a normal Terminal window, not inside tmux, screen or a script.');
  // A closed window must not crash a kept-awake session.
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});
  await clearStaleControlSocket(socketPath);
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  let connection: Connection | undefined;
  const control = controlServer({
    store,
    status: () => ({ kind: 'connect', version: version(), origin: connection?.origin ?? '',
      keep: connection?.keep ?? false, lid: connection?.lid ?? false,
      tailscaleWillStop: connection?.tailscaleWillStop ?? false,
      phones: connection?.server?.phoneCount ?? 0, pairingAvailable: !!admin.terminal && !admin.terminal.gone }),
    pair: async () => { await started; return showPairing(admin, connection!.origin, connection!.server, menu); },
    revoke: id => connection!.server.revoke(id),
    stop: async (mode, report) => {
      await started;
      if (mode === 'keep') { connection!.keepAwake(); return true; }
      return connection!.drop(report);
    },
    lid: async () => { await started; return connection!.lidEnabled(); },
    open: async (path, session) => { await started; return connection!.server.openFile(path, session); },
  });
  let claimed = false;
  const release = () => {
    control.close();
    if (claimed && existsSync(socketPath)) unlinkSync(socketPath);
    claimed = false;
  };
  const ending = new AbortController();
  let menu: SessionMenu | undefined;
  let stopMenuOpen = false;
  // Until the connection is open, an interrupt rolls back as soon as it can.
  let interrupted = false;
  const early = () => { interrupted = true; say('\nStopping as soon as startup finishes...'); };
  process.on('SIGINT', early); process.on('SIGTERM', early); process.on('SIGHUP', early);
  say('Starting Latch...');
  try {
    connection = await Connection.start({
      run: system.run, interactive: system.interactive, store, tailscale,
      openApp: () => system.run('/usr/bin/open', ['-g', '-a', 'Tailscale']),
      print: say, warn: admin.warn, notify: createNotifier(admin.terminal, { level: () => readSettings(dir).notifications }),
      claim: async () => { await listenControl(control, socketPath); claimed = true; },
      ...system.overrides,
    }, { port, httpsPort, uiDir: system.uiDir });
  } catch (error) { release(); throw error; }
  ready();
  process.off('SIGINT', early); process.off('SIGTERM', early); process.off('SIGHUP', early);

  const live = connection;
  // One queue with the QR code, so that text is never drawn over it and then erased.
  const show = (text: string) => {
    if (admin.terminal && !admin.terminal.gone) void admin.terminal.send(text);
    else process.stdout.write(text);
  };
  const drop = () => { menu?.end(); ending.abort(); void live.drop(say); };
  const keep = async (lid: boolean) => {
    live.keepAwake();
    say('Keeping this Mac awake and reachable. You can close this window.');
    if (lid && !live.lid) {
      say(LID_WARNING);
      if (await confirm(process.stdin, text => process.stdout.write(text), 'Turn it on?', ending.signal)) {
        say('');
        say(lidMessage(await live.enableLid()));
      } else say('\nClosed-lid mode left off. Leave the lid open.');
    } else if (!live.lid) say('Leave the lid open: closing it puts the Mac to sleep.');
    say('To disconnect: press Ctrl-C, or run `latch stop --drop`.');
  };
  const askStop = async (signal: AbortSignal) => {
    stopMenuOpen = true;
    try {
      const choice = await askChoice(process.stdin, show, menuText(live.tailscaleWillStop, live.lid), live.lid,
        AbortSignal.any([signal, ending.signal]));
      if (choice === undefined) return;
      say('');
      if (choice === 'drop') drop();
      else if (choice === 'keep' || choice === 'lid') await keep(choice === 'lid');
      else say('Latch keeps running.');
    } catch (error) { say(describe(error)); }
    finally { stopMenuOpen = false; }
  };
  process.on('SIGINT', () => {
    if (live.dropping) return;
    if (stopMenuOpen || !process.stdin.isTTY || admin.terminal?.gone || !menu?.interrupt()) drop();
  });
  process.on('SIGTERM', drop);
  process.on('SIGHUP', () => {
    if (!live.keep) { drop(); return; }
    // Kept awake: forget the closed window. Notifications fall back to macOS banners.
    if (admin.terminal) admin.terminal.gone = true;
    menu?.end();
    ending.abort();
    live.server.closePairing();
    if (admin.fd !== undefined) { try { closeSync(admin.fd); } catch { /* already closed */ } admin.fd = undefined; }
  });
  void live.closed.then(ok => {
    // Give the terminal back first, or it is left in raw mode.
    menu?.end();
    ending.abort();
    say(ok ? 'Latch is disconnected.' : 'Latch stopped, but some changes remain. Run `latch stop` to finish.');
    process.exitCode = ok ? 0 : 1;
    // Let a waiting `latch stop` read the result, then let the process end once its shells have,
    // so that a shell ignoring the hangup is still force-killed. The last timer is only a backstop.
    setTimeout(() => { release(); process.stdin.destroy(); setTimeout(() => process.exit(), 8000).unref(); }, 200);
  });
  if (interrupted) { drop(); return; }
  say(`\nLatch is ready at ${live.origin}`);
  if (process.stdin.isTTY) {
    // A terminal that goes away reports an error here; the signal handlers deal with it.
    process.stdin.on('error', () => {});
    menu = new SessionMenu({ input: process.stdin, print: show,
      canPair: () => !!admin.terminal && !admin.terminal.gone,
      pairing: () => live.server.pairingOpen,
      showPairing: () => showPairing(admin, live.origin, live.server, menu),
      closePairing: () => live.server.closePairing(), askStop });
  }
  if (!pairNow) say('Your paired phones can connect now.');
  if (options['--lid-closed']) {
    stopMenuOpen = true;
    try { await keep(true); } finally { stopMenuOpen = false; }
  }
  if (pairNow && !live.dropping) {
    const error = await showPairing(admin, live.origin, live.server, menu);
    if (error) say('The QR code could not be shown. Enlarge this window, then press p.');
  }
  if (!menu) { say('Press Ctrl-C to stop.'); return; }
  if (!live.dropping) await menu.run();
}

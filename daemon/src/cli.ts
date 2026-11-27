#!/usr/bin/env -S npx tsx
import { announceListening } from './startup-output.js';
import { clearStaleControlSocket } from './control-socket.js';
import { closeSync, existsSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { resolveHost, validateOrigin } from './bind.js';
import { LatchServer } from './server.js';
import { createNotifier } from './notify.js';
import { adminTerminalAllowed, readServe, serveCommand, SERVE_WARNING, watchServe } from './serve.js';
import { isAdminTty } from './pty-registry.js';
import { installAgent, uninstallAgent } from './agent.js';
import { displayPairing } from './pairing-display.js';
import { controlRequest, controlServer, listenControl, notRunning } from './control.js';
import { adminTerminal, connectCommand, doctorCommand, flags, portFlag, printStatus, running, say, openCommand, settingsCommand, showPairing, stopCommand, version } from './commands.js';
import { readState } from './state.js';
import { describe } from './stop.js';
import { shellHook } from './shell-hook.js';
import { readSettings } from './settings.js';
import { home, Store } from './store.js';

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

async function main() {
  if (process.getuid?.() === 0) throw new Error('Latch must not run as root');
  const args = process.argv.slice(2);
  const command = args.shift();
  if (command === undefined || ['help', '--help', '-h'].includes(command)) { say(HELP); return; }
  if (['--version', '-v', 'version'].includes(command)) { say(version()); return; }
  if (command === 'connect') return connectCommand(args);
  if (command === 'doctor') return doctorCommand(args);
  if (command === 'open') return openCommand(home(), args);
  if (command === 'settings') return settingsCommand(new Store().dir, args);
  if (command === 'shell-hook') {
    if (args.length) throw new Error('Usage: latch shell-hook');
    process.stdout.write(shellHook()); return;
  }
  if (command === 'stop') return stopCommand(new Store().dir, args);
  if (command === 'status') {
    if (args.length) throw new Error('Usage: latch status');
    const dir = new Store().dir;
    const status = await running(join(dir, 'control.sock'));
    if (status) { printStatus(status); return; }
    say('Latch is not running. Start it with `latch connect`.');
    if (readState(dir)) say('The last run did not finish cleaning up. Run `latch stop`.');
    return;
  }
  if (command === 'pair') {
    if (!adminTerminalAllowed(process.stdout.isTTY, process.env)) {
      throw new Error('Pairing requires an admin controlling TTY');
    }
    if (args.length) throw new Error('Usage: latch pair');
  }
  if (command === 'install-agent' || command === 'uninstall-agent') {
    const entry = fileURLToPath(import.meta.url);
    if (command === 'uninstall-agent') {
      if (args.length) throw new Error('Usage: latch uninstall-agent');
      await uninstallAgent({ entry });
    } else {
      const options = flags(args, { '--origin': 'value', '--port': 'value' });
      if (!options['--origin']) throw new Error('--origin is required');
      await installAgent(options['--origin'], portFlag(options['--port'], 8787), { entry });
    }
    return;
  }
  if (!['pair', 'revoke', 'devices', 'start', 'up'].includes(command)) throw new Error(`Unknown command ${command}. Run \`latch help\`.`);
  const storeExisted = existsSync(join(process.env.LATCH_HOME || join(homedir(), '.latch'), 'devices.json'));
  const store = new Store();
  const socketPath = join(store.dir, 'control.sock');
  if (command === 'pair' || command === 'revoke' || command === 'devices') {
    if (command === 'devices' && args.length) throw new Error('Usage: latch devices');
    const id = args[0];
    if (command === 'revoke' && (!id || args.length !== 1)) {
      throw new Error('Usage: latch revoke <id>|--all');
    }
    try {
      const result = await controlRequest(socketPath, command === 'revoke' ? { command, id } : { command });
      if (command === 'devices') for (const device of result.devices) say(JSON.stringify(device));
      if (command === 'pair') say("Pairing window opened. Look at the daemon's terminal.");
    } catch (error) {
      if (command === 'pair' && (error as Error).message === 'Admin TTY unavailable') {
        throw new Error('Latch has no window that can show a code. Run `latch connect` and press p.');
      }
      if (command === 'pair' && notRunning(error)) throw new Error('Latch is not running. Start it with `latch connect`.');
      if (command === 'pair' || !notRunning(error)) throw error;
      if (command === 'devices') {
        for (const { hash: _hash, ...device } of store.list()) say(JSON.stringify(device));
        say('Daemon was not running; devices listed from disk.');
      } else {
        if (!store.revoke(id!)) throw new Error('Device not found');
        say('Control socket unreachable; devices removed from disk. A running daemon drops them within a few seconds; if one is running, check `latch devices` after.');
      }
    }
    return;
  }
  let host: string | undefined;
  let origin = process.env.LATCH_ORIGIN;
  let port = 8787;
  let dev = false;
  let pair = false;
  let uiDir: string | undefined;
  while (args.length) {
    const flag = args.shift();
    if (flag === '--pair' && command === 'up') pair = true;
    else if (flag === '--host') { host = args.shift(); if (!host) throw new Error('Missing host'); }
    else if (flag === '--origin') origin = args.shift();
    else if (flag === '--ui-dir') { uiDir = args.shift(); if (!uiDir) throw new Error('Missing UI directory'); }
    else if (flag === '--port') {
      const value = args.shift();
      if (!value || !/^\d+$/.test(value)) throw new Error('Invalid port');
      port = Number(value);
    } else if (flag === '--allow-loopback') dev = true;
    else throw new Error(`Unknown option ${flag}`);
  }
  if (!origin) throw new Error('--origin or LATCH_ORIGIN is required');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid port');
  if (command === 'up' && (dev || host !== undefined)) throw new Error('Invalid up option');
  host = resolveHost(host);
  validateOrigin(origin, dev);
  if (dev) console.error('Warning: loopback development mode is not a phone connection.');
  await clearStaleControlSocket(socketPath);
  const admin = await adminTerminal();
  const daemon = new LatchServer({ host, port, origin, store, notify: createNotifier(admin.terminal, { level: () => readSettings(store.dir).notifications }), uiDir,
    phoneWithdrawn: !dev, warn: admin.warn });
  let startupReady!: () => void;
  const startup = new Promise<void>(resolve => { startupReady = resolve; });
  const control = controlServer({ store, status: () => ({ kind: 'start' }), revoke: id => daemon.revoke(id),
    open: async (path, session) => { await startup; return daemon.openFile(path, session); },
    pair: async () => { await startup; return showPairing(admin, origin!, daemon); } });
  let ownsControlSocket = false;
  try {
    await listenControl(control, socketPath);
    ownsControlSocket = true;
    await daemon.listen();
  } catch (error) {
    control.close();
    if (ownsControlSocket && existsSync(socketPath)) unlinkSync(socketPath);
    await daemon.close();
    throw error;
  }
  let stopServeWatch: (() => void) | undefined;
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    stopServeWatch?.();
    control.close();
    if (ownsControlSocket && existsSync(socketPath)) unlinkSync(socketPath);
    await daemon.close();
    if (admin.fd !== undefined) closeSync(admin.fd);
  };
  if (!dev) {
    const serve = await readServe(origin, port);
    daemon.setPhoneWithdrawn(!serve.matches);
    if (!serve.matches) {
      if (serve.verified && !serve.funnel) say(serveCommand(port));
      else console.error(SERVE_WARNING);
    }
    await announceListening(done => { process.stdout.write(`Listening on ${host}:${port}; allowed origin ${origin}\n`, done); }, async () => {
      startupReady();
      if (serve.matches && command === 'up' && (pair || (storeExisted && store.list().length === 0)) &&
          admin.fd !== undefined && await isAdminTty(admin.fd) && admin.terminal && !admin.terminal.gone) {
        await displayPairing(admin.terminal, origin!, process.stdout,
          onEnd => daemon.openPairing(onEnd), () => daemon.closePairing());
      }
    });
    stopServeWatch = watchServe(() => readServe(origin!, port),
      withdrawn => daemon.setPhoneWithdrawn(withdrawn), admin.warn, setInterval, clearInterval,
      !serve.matches);
  }
  if (dev) { await new Promise<void>(resolve => process.stdout.write(`Listening on ${host}:${port}; allowed origin ${origin}\n`, () => resolve())); startupReady(); }
  process.on('SIGINT', () => { void stop(); });
  process.on('SIGTERM', () => { void stop(); });
}
main().catch(error => {
  console.error(describe(error));
  process.exitCode = 1;
});

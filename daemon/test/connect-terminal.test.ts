import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as pty from 'node-pty';

const skip = process.platform !== 'darwin' || process.getuid?.() === 0;

async function start(args: string[] = []) {
  const root = mkdtempSync(join(tmpdir(), 'latch-term-'));
  const ui = join(root, 'ui'); mkdirSync(ui); writeFileSync(join(ui, 'index.html'), 'ok');
  const log = join(root, 'log'); writeFileSync(log, '');
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as { port: number };
  await new Promise(resolve => probe.close(resolve));
  const env = { ...process.env, LATCH_HOME: join(root, 'home'), HARNESS_LOG: log, HARNESS_UI: ui,
    LATCH_SERVED_PTY: '', TMUX: '', STY: '' } as Record<string, string>;
  const child = pty.spawn(process.execPath, ['--import', 'tsx', 'test/harness.ts', '--port', String(port), ...args],
    { cwd: process.cwd(), cols: 100, rows: 60, env });
  let output = ''; child.onData(data => { output += data; });
  let code: number | undefined;
  const exit = new Promise<void>(resolve => child.onExit(event => { code = event.exitCode; resolve(); }));
  const until = async (check: () => boolean, label: string) => {
    for (let i = 0; i < 500; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
    throw new Error(`Timed out waiting for ${label}: ${output}`);
  };
  const cli = (...command: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...command],
    { cwd: process.cwd(), env, encoding: 'utf8', timeout: 10_000 });
  // Asynchronous, so that the terminal keeps being read while the other command runs.
  // In its own terminal, as another window is.
  const spawnCli = (...command: string[]) => new Promise<number>(resolve => {
    const other = pty.spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...command],
      { cwd: process.cwd(), cols: 100, rows: 60, env });
    other.onData(() => {});
    other.onExit(event => resolve(event.exitCode));
  });
  // A first run has no paired phone, so it opens on the QR code.
  const ready = async () => {
    await until(() => output.includes('Press any key to go back'), 'code');
    child.write('x');
    await until(() => output.includes('Choose:'), 'menu');
  };
  return { child, until, exit, cli, spawnCli, ready, root, output: () => output, code: () => code, log: () => readFileSync(log, 'utf8'),
    socket: join(root, 'home', 'control.sock'), state: join(root, 'home', 'state.json'),
    async cleanup() { if (code === undefined) { child.kill('SIGKILL'); await exit; } rmSync(root, { recursive: true, force: true }); } };
}

test('connect shows a QR code, and Ctrl-C then d disconnects cleanly', { skip }, async () => {
  const t = await start();
  try {
    await t.ready();
    assert.match(t.output(), /Pairing code: \d{3}-\d{3}\r?\n/);
    t.child.write('\x03');
    await t.until(() => t.output().includes('How do you want to stop?'), 'menu');
    assert.doesNotMatch(t.log(), /off/);
    t.child.write('d');
    await t.exit;
    assert.equal(t.code(), 0);
    assert.match(t.log(), /serve --https=443 off/);
    assert.equal(existsSync(t.socket), false);
    assert.equal(existsSync(t.state), false);
  } finally { await t.cleanup(); }
});

const count = (text: string, part: string) => text.split(part).length - 1;

test('p shows a new QR code in the same window, and any key returns to the menu', { skip }, async () => {
  const t = await start();
  try {
    await t.until(() => t.output().includes('Press any key to go back'), 'first code');
    assert.doesNotMatch(t.output(), /Choose:/);
    t.child.write('x'); await t.until(() => count(t.output(), 'Choose:') === 1, 'menu');
    assert.match(t.output(), /p {2}Pair a phone/);
    assert.equal(count(t.output(), '\x1b[?1049l'), 1, 'code erased');
    t.child.write('p'); await t.until(() => count(t.output(), 'Pairing code:') === 2, 'second code');
    t.child.write('\x1b'); await t.until(() => count(t.output(), 'Choose:') === 2, 'menu again');
    assert.equal(count(t.output(), '\x1b[?1049l'), 2);
    assert.ok(t.output().lastIndexOf('Choose:') > t.output().lastIndexOf('\x1b[?1049l'), 'menu is on the main screen');
    assert.equal(t.code(), undefined);
  } finally { await t.cleanup(); }
});

test('latch pair from another window shows the code over the menu, and Ctrl-C there asks how to stop', { skip }, async () => {
  const t = await start();
  try {
    await t.ready();
    const other = t.spawnCli('pair');
    await t.until(() => count(t.output(), 'Pairing code:') === 2, 'code from latch pair');
    assert.equal(await other, 0);
    t.child.write('\x03'); await t.until(() => t.output().includes('How do you want to stop?'), 'stop menu');
    assert.ok(t.output().lastIndexOf('How do you want to stop?') > t.output().lastIndexOf('\x1b[?1049l'));
    t.child.write('d'); await t.exit;
    assert.equal(t.code(), 0);
  } finally { await t.cleanup(); }
});

test('s at the menu asks how to stop, and a disconnect from outside ends the waiting menu', { skip }, async () => {
  const t = await start();
  try {
    await t.ready();
    t.child.write('s'); await t.until(() => t.output().includes('Press a key'), 'stop menu');
    t.child.write('c'); await t.until(() => count(t.output(), 'Choose:') === 2, 'menu again');
    assert.equal(await t.spawnCli('stop', '--drop'), 0);
    await t.exit;
    assert.equal(t.code(), 0);
  } finally { await t.cleanup(); }
});

test('cancel keeps running, and a second Ctrl-C at the menu disconnects', { skip }, async () => {
  const t = await start();
  try {
    await t.ready();
    t.child.write('\x03'); await t.until(() => t.output().includes('Press a key'), 'menu');
    t.child.write('c'); await t.until(() => t.output().includes('Latch keeps running'), 'cancel');
    assert.equal(t.code(), undefined);
    t.child.write('\x03'); await t.until(() => t.output().split('Press a key').length === 3, 'second menu');
    t.child.write('\x03'); await t.exit;
    assert.match(t.log(), /serve --https=443 off/);
  } finally { await t.cleanup(); }
});

test('closing the window before choosing keep disconnects', { skip }, async () => {
  const t = await start();
  try {
    await t.ready();
    t.child.kill('SIGHUP'); await t.exit;
    assert.match(t.log(), /serve --https=443 off/);
    assert.equal(existsSync(t.socket), false);
  } finally { await t.cleanup(); }
});

test('keep survives closing the window, and latch stop --drop ends it', { skip }, async () => {
  const t = await start();
  try {
    await t.ready();
    t.child.write('\x03'); await t.until(() => t.output().includes('Press a key'), 'menu');
    t.child.write('k'); await t.until(() => t.output().includes('To disconnect'), 'keep');
    t.child.kill('SIGHUP');
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(t.code(), undefined, 'still running');
    assert.match(t.log(), /caffeinate -is/);
    const status = t.cli('status');
    assert.match(status.stdout, /Keep awake:\s+on/);
    assert.match(status.stdout, /needs a restart/);
    assert.notEqual(t.cli('pair').status, 0);
    const stop = t.cli('stop', '--drop');
    assert.equal(stop.status, 0, stop.stderr);
    assert.match(stop.stdout, /Latch is disconnected/);
    await t.exit;
    assert.match(t.log(), /caffeinate stopped/);
    assert.match(t.cli('status').stdout, /not running/);
  } finally { await t.cleanup(); }
});

test('keep survives the terminal itself going away', { skip }, async () => {
  const t = await start();
  try {
    await t.ready();
    t.child.write('\x03'); await t.until(() => t.output().includes('Press a key'), 'menu');
    t.child.write('k'); await t.until(() => t.output().includes('To disconnect'), 'keep');
    // Closes the terminal device, as closing the window does.
    (t.child as unknown as { destroy(): void }).destroy();
    await new Promise(resolve => setTimeout(resolve, 800));
    assert.match(t.cli('status').stdout, /Latch is running/);
    assert.equal(t.cli('stop', '--drop').status, 0);
    for (let i = 0; i < 200 && existsSync(t.socket); i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(existsSync(t.socket), false);
    assert.match(t.log(), /serve --https=443 off/);
  } finally { await t.cleanup(); }
});

test('a crashed run is cleaned up by latch stop', { skip }, async () => {
  const t = await start();
  try {
    await t.ready();
    t.child.kill('SIGKILL'); await t.exit;
    assert.match(t.cli('status').stdout, /did not finish cleaning up/);
  } finally { await t.cleanup(); }
});

test('help, version and unknown commands', { skip }, () => {
  const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { encoding: 'utf8', timeout: 10_000 });
  assert.match(run().stdout, /latch connect/);
  assert.match(run('--version').stdout, /^\d+\.\d+\.\d+/);
  const unknown = run('conect');
  assert.notEqual(unknown.status, 0); assert.match(unknown.stderr, /latch help/);
});

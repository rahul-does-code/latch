import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentPlist, uninstallAgent } from '../src/agent.js';
import { mkdtempSync, mkdirSync, statSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Installed copies run compiled JavaScript; any existing .js file stands in for it.
const compiled = join(mkdtempSync(join(tmpdir(), 'latch-entry-')), 'cli.js');
writeFileSync(compiled, '');

test('agent plist has fixed arguments and rejects invalid inputs', () => {
  const plist = agentPlist('https://mac.tail.ts.net', 8787, '/usr/bin/node', '/a/latch.js');
  assert.match(plist, /<string>\/usr\/bin\/node<\/string>\n<string>\/a\/latch.js<\/string>\n<string>start<\/string>\n<string>--origin<\/string>/);
  assert.doesNotMatch(plist, /Standard(?:Out|In|Error)Path|--pair|--host/);
  assert.match(plist, /<key>PATH<\/key><string>\/opt\/homebrew\/bin:\/usr\/local\/bin:\/usr\/bin:\/bin<\/string>/);
  assert.match(plist, /<key>TERM<\/key><string>xterm-256color<\/string>/);
  assert.throws(() => agentPlist('https://mac.tail.ts.net/<evil>', 8787, '/usr/bin/node', '/a/latch.js'));
  assert.throws(() => agentPlist('https://mac.tail.ts.net', 80, '/usr/bin/node', '/a/latch.js'));
});

test('uninstall uses only the fixed label and path', async () => {
  const home = mkdtempSync(join(tmpdir(), 'latch-agent-'));
  const calls: string[][] = [];
  const exec = ((_file: string, args: string[], _options: unknown, cb: (err: null) => void) => { calls.push(args); cb(null); }) as any;
  const dir = join(home, 'Library', 'LaunchAgents');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'com.latch.daemon.plist');
  writeFileSync(path, 'existing');
  try {
    await uninstallAgent({ home, uid: 501, entry: '/latch', exec });
    assert.deepEqual(calls, [['bootout', 'gui/501/com.latch.daemon']]);
    assert.throws(() => statSync(path));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('installation confirms using the terminal and writes private exclusive plist', async () => {
  const { installAgent } = await import('../src/agent.js');
  const { openSync, closeSync, readFileSync } = await import('node:fs');
  const home = mkdtempSync(join(tmpdir(), 'latch-agent-'));
  const fd = openSync('/dev/null', 'r+');
  let index = 0;
  let printed = '';
  const calls: string[][] = [];
  const exec = ((_file: string, args: string[], _options: unknown, cb: (err: null) => void) => { calls.push(args); cb(null); }) as any;
  const read = ((_fd: number, buffer: Buffer) => { buffer[0] = Buffer.from('yes\n')[index++]; return 1; }) as any;
  const write = ((_fd: number, text: string) => { printed += text; return text.length; }) as any;
  const options = { home, uid: 501, entry: compiled, node: process.execPath, tty: fd, exec, isTTY: () => true, read, write };
  try {
    await installAgent('https://mac.tail.ts.net', 8787, options);
    const path = join(home, 'Library', 'LaunchAgents', 'com.latch.daemon.plist');
    const plist = readFileSync(path, 'utf8');
    assert.ok(printed.startsWith(plist));
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepEqual(calls, [['bootstrap', 'gui/501', path]]);
    index = 0;
    await assert.rejects(installAgent('https://mac.tail.ts.net', 8787, options));
    assert.equal(readFileSync(path, 'utf8'), plist);
  } finally { closeSync(fd); rmSync(home, { recursive: true, force: true }); }
});

test('installation rejects served terminals, non-terminals and unresolved executable paths', async () => {
  const { installAgent } = await import('../src/agent.js');
  const base = { uid: 501, entry: compiled, node: process.execPath,
    tty: 0, isTTY: () => true };
  await assert.rejects(installAgent('https://mac.tail.ts.net', 8787, { ...base, env: { LATCH_SERVED_PTY: '1' } }), /Admin TTY/);
  await assert.rejects(installAgent('https://mac.tail.ts.net', 8787, { ...base, env: {}, isTTY: () => false }), /Admin TTY/);
  await assert.rejects(installAgent('https://mac.tail.ts.net', 8787, { ...base, env: {}, entry: '../x' }));
  await assert.rejects(installAgent('https://mac.tail.ts.net', 8787, { ...base, env: {}, node: '/does-not-exist' }));
});

test('bootstrap failure permits retry; bootout only retains plist for unexpected failures', async () => {
  const { installAgent } = await import('../src/agent.js');
  const home = mkdtempSync(join(tmpdir(), 'latch-agent-retry-'));
  const path = join(home, 'Library', 'LaunchAgents', 'com.latch.daemon.plist');
  let index = 0;
  const read = ((_fd: number, buffer: Buffer) => { buffer[0] = Buffer.from('y\n')[index++]; return 1; }) as any;
  const fail = ((_file: string, _args: string[], _opts: unknown, cb: (err: Error, stdout: string, stderr: string) => void) => cb(new Error('bootstrap failed'), '', 'failure')) as any;
  const opts = { home, uid: 501, entry: compiled, node: process.execPath,
    tty: 0, isTTY: () => true, read, write: (() => 0) as any, exec: fail };
  try {
    await assert.rejects(installAgent('https://mac.tail.ts.net', 8787, opts));
    assert.throws(() => statSync(path));
    writeFileSync(path, 'agent');
    await assert.rejects(uninstallAgent(opts), /plist retained/);
    assert.equal(statSync(path).isFile(), true);
    const missing = ((_file: string, _args: string[], _opts: unknown, cb: (err: Error, stdout: string, stderr: string) => void) => cb(new Error('failed'), '', 'Could not find service: no such process')) as any;
    await uninstallAgent({ ...opts, exec: missing });
    assert.throws(() => statSync(path));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('uninstall leaves unrelated relative paths alone', async () => {
  const home = mkdtempSync(join(tmpdir(), 'latch-agent-'));
  const unrelated = join(home, 'x');
  writeFileSync(unrelated, 'keep');
  const dir = join(home, 'Library', 'LaunchAgents');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'com.latch.daemon.plist'), 'agent');
  const exec = ((_file: string, _args: string[], _options: unknown, cb: (err: null) => void) => cb(null)) as any;
  try {
    await uninstallAgent({ home, uid: 501, entry: '../x', exec });
    assert.equal(statSync(unrelated).isFile(), true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a startup agent is refused when running from source', async () => {
  const { installAgent } = await import('../src/agent.js');
  await assert.rejects(installAgent('https://mac.tail.ts.net', 8787, { uid: 501, env: {}, tty: 0, isTTY: () => true,
    node: process.execPath, entry: join(process.cwd(), 'src/cli.ts') }), /install\.sh/);
});

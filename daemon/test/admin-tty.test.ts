import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as pty from 'node-pty';

test('startup captures and verifies the controlling terminal device', async t => {
  const probe = spawnSync('/bin/ps', ['-o', 'tty=', '-p', String(process.pid)]);
  if (probe.error && (probe.error as NodeJS.ErrnoException).code === 'EPERM') {
    t.skip('sandbox blocks ps');
    return;
  }
  const program = `
    import { captureAdminTty } from './src/admin-tty.ts';
    import { isAdminTty, registerPtyRegistry } from './src/pty-registry.ts';
    import { closeSync } from 'node:fs';
    const unregister = registerPtyRegistry(() => []);
    const fd = captureAdminTty();
    console.log('CAPTURE=' + (fd !== undefined && await isAdminTty(fd)));
    if (fd !== undefined) closeSync(fd);
    unregister();
  `;
  const child = pty.spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', program], {
    cwd: process.cwd(), env: { ...process.env } as Record<string, string>,
    name: 'xterm-256color', cols: 80, rows: 24,
  });
  let output = '';
  child.onData(data => { output += data; });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('PTY test timed out')); }, 5000);
    child.onExit(() => { clearTimeout(timer); resolve(); });
  });
  assert.match(output, /CAPTURE=true/);
});

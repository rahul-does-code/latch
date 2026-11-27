import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enableLid, releaseLid, releasePath, sleepDisabled, watchdogScript } from '../src/power.js';
import type { Run } from '../src/system.js';

const reply = (stdout: string, code = 0) => ({ code, stdout, stderr: '', timedOut: false });

function mac(disabled: 0 | 1) {
  const world = { disabled, prompts: [] as string[][] };
  const run: Run = async file => file === '/bin/ps' ? reply('Wed Nov 25 18:00:00 2026\n') :
    reply(`System-wide power settings:\n SleepDisabled\t\t${world.disabled}\nCurrently in use:\n sleep 1\n`);
  return { world, run };
}

test('sleep state is parsed, and unreadable output is not guessed', async () => {
  assert.equal(await sleepDisabled(mac(1).run), 1);
  assert.equal(await sleepDisabled(async () => reply('Currently in use:\n sleep 1\n')), 0);
  assert.equal(await sleepDisabled(async () => reply('', 1)), undefined);
});

test('already disabled sleep is left alone with no password prompt', async () => {
  const m = mac(1);
  const result = await enableLid({ run: m.run, dir: '/nonexistent', pid: 1,
    interactive: async () => assert.fail('must not prompt'), beforeChange: () => assert.fail('must not claim') });
  assert.equal(result, 'already');
});

test('closed-lid mode runs one constant script through sudo', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-lid-'));
  const m = mac(0);
  try {
    const result = await enableLid({ run: m.run, dir, pid: 4242, pause: async () => {},
      interactive: async (file, args) => { m.world.prompts.push([file, ...args]); m.world.disabled = 1; return 0; } });
    assert.equal(result, 'enabled');
    assert.deepEqual(m.world.prompts, [['/usr/bin/sudo', '-b', '/bin/sh', '-c', watchdogScript(), 'latch-watchdog',
      '4242', 'Wed Nov 25 18:00:00 2026', releasePath(dir)]]);
    assert.equal(await releaseLid({ run: m.run, dir, pause: async () => {}, attempts: 2 }), false);
    assert(existsSync(releasePath(dir)));
    m.world.disabled = 0;
    assert.equal(await releaseLid({ run: m.run, dir }), true);
    assert.equal(await enableLid({ run: m.run, dir, pid: 1, interactive: async () => 1 }), 'declined');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// The real script, run unprivileged against stand-ins for pmset and ps.
for (const trigger of ['release', 'process exit', 'low battery', 'terminate'] as const) {
  test(`the watchdog restores sleep on ${trigger}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'latch-dog-'));
    const log = join(dir, 'log'), release = join(dir, 'release'), alive = join(dir, 'alive'), battery = join(dir, 'battery');
    const tool = (name: string, body: string) => { const path = join(dir, name); writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); return path; };
    writeFileSync(alive, 'started\n'); writeFileSync(battery, "Now drawing from 'AC Power'\n");
    const pmset = tool('pmset', `if [ "$1" = -g ]; then cat '${battery}'; else echo "$*" >> '${log}'; fi`);
    const ps = tool('ps', `cat '${alive}' 2>/dev/null`);
    const child = spawn('/bin/sh', ['-c', watchdogScript({ pmset, ps }), 'latch-watchdog', '123', 'started', release], { stdio: 'ignore' });
    const exited = new Promise(resolve => child.once('exit', resolve));
    try {
      for (let i = 0; i < 100 && !existsSync(log); i++) await new Promise(resolve => setTimeout(resolve, 20));
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.equal(readFileSync(log, 'utf8'), '-a disablesleep 1\n');
      child.kill('SIGHUP'); child.kill('SIGINT');
      if (trigger === 'release') writeFileSync(release, '');
      if (trigger === 'process exit') rmSync(alive);
      if (trigger === 'low battery') writeFileSync(battery, "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t15%; discharging\n");
      if (trigger === 'terminate') child.kill('SIGTERM');
      await exited;
      assert.equal(readFileSync(log, 'utf8'), '-a disablesleep 1\n-a disablesleep 0\n');
    } finally { child.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); }
  });
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { Tmux, validTmuxName, type Exec } from '../src/tmux.js';

test('list uses the fixed argv, scrubbed environment and validates names', async () => {
  const calls: unknown[][] = [];
  const exec: Exec = (file, args, options, cb) => {
    calls.push([file, args, options]);
    queueMicrotask(() => cb(null, ['ok', '-d', 'foo.bar', '=x', '$0', 'a;id', '$(id)',
      ...Array.from({length: 70}, (_, i) => `name${i}`)].join('\n')));
    return {} as ChildProcess;
  };
  const tmux = new Tmux({binary: '/bin/tmux', execFile: exec,
    env: {HOME: '/home', PATH: '/bin', TMUX: 'x', TMUX_PANE: 'y', TMUX_TMPDIR: 'z', SSH_AUTH_SOCK: 'evil'}});
  const names = await tmux.list();
  assert.equal(names?.length, 64);
  assert.equal(names?.[0], 'ok');
  const [file, args, options] = calls[0] as [string, string[], Record<string, unknown>];
  assert.equal(file, '/bin/tmux');
  assert.deepEqual(args, ['list-sessions', '-F', '#{session_name}']);
  assert.deepEqual(options.env, {HOME: '/home', PATH: '/bin'});
  assert.equal(options.detached, true);
  assert.equal(options.shell, undefined);
  for (const name of ['-d', 'foo.bar', '=x', '$0', 'a;id', '$(id)', 'a\nb']) assert(!validTmuxName(name));
});

test('failed commands expose no stderr and concurrent calls are serialized', async () => {
  let active = 0; let peak = 0;
  const exec: Exec = (_file, _args, _options, cb) => {
    active++; peak = Math.max(active, peak);
    setImmediate(() => { active--; cb(new Error('secret-token'), 'secret-token'); });
    return {} as ChildProcess;
  };
  const tmux = new Tmux({binary: '/bin/tmux', execFile: exec});
  assert.deepEqual(await Promise.all([tmux.list(), tmux.list()]), [undefined, undefined]);
  assert.equal(peak, 1);
});

test('missing or relative tmux is never executed or used for import', async () => {
  let called = false;
  const tmux = new Tmux({ binary: 'tmux', env: { PATH: '/definitely/missing' },
    execFile: () => { called = true; throw new Error('unexpected'); } });
  assert.equal(await tmux.list(), undefined);
  assert.throws(() => tmux.attachSpec('ok'));
  assert.equal(called, false);
});

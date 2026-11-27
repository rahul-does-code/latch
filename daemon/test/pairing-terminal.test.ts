import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pairingTerminalSafe } from '../src/pairing-terminal.js';

for (const scenario of ['pane match', 'no server', 'no socket', 'socket denied', 'tmux failure', 'tmux ancestor', 'screen ancestor', 'failed walk', 'plain terminal'] as const) {
  test(`pairing terminal check: ${scenario}`, async () => {
    const run = async (file: string) => {
      if (file !== '/bin/ps') {
        if (scenario === 'no server') return { stdout: '', stderr: 'no server running on /tmp/tmux', error: Object.assign(new Error('exit'), { code: 1 }) };
        if (scenario === 'no socket') return { stdout: '', stderr: 'error connecting to /private/tmp/tmux-501/default (No such file or directory)\n', error: Object.assign(new Error('exit'), { code: 1 }) };
        if (scenario === 'socket denied') return { stdout: '', stderr: 'error connecting to /private/tmp/tmux-501/default (Permission denied)\n', error: Object.assign(new Error('exit'), { code: 1 }) };
        if (scenario === 'tmux failure') return { stdout: '', stderr: 'permission denied', error: Object.assign(new Error('exit'), { code: 1 }) };
        return { stdout: scenario === 'pane match' ? '/dev/ttys001\n' : '', stderr: '' };
      }
      if (scenario === 'failed walk') return { stdout: '', stderr: '', error: new Error('failed') };
      const comm = scenario === 'tmux ancestor' ? 'tmux' : scenario === 'screen ancestor' ? 'screen' : 'zsh';
      return { stdout: `1 ${comm}\n`, stderr: '' };
    };
    const safe = await pairingTerminalSafe(3, { binary: '/usr/bin/tmux', pid: 123, run, matches: () => true });
    assert.equal(safe, scenario === 'no server' || scenario === 'no socket' || scenario === 'plain terminal');
  });
}

import { execFile } from 'node:child_process';
import { fstatSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { findTmuxBinary } from './tmux.js';

type Run = (file: string, args: string[]) => Promise<{ stdout: string; stderr: string; error?: Error & { code?: string | number; killed?: boolean } }>;
const run: Run = (file, args) => new Promise(resolve => {
  execFile(file, args, { env: { HOME: process.env.HOME, USER: process.env.USER, PATH: '/usr/bin:/bin', LANG: 'C' }, timeout: 2000, maxBuffer: 1024 * 1024 },
    (error, stdout, stderr) => resolve({ error: error ?? undefined, stdout, stderr }));
});

// A missing socket means no server; newer tmux (e.g. 3.8) reports it as a connect error.
const noServer = /^(?:no server running(?: on [^\n]*)?|error connecting to [^\n]+ \(No such file or directory\))\s*$/i;

export async function pairingTerminalSafe(fd: number, options: {
  run?: Run; binary?: string | null; pid?: number;
  matches?: (fd: number, path: string) => boolean;
} = {}): Promise<boolean> {
  const execute = options.run ?? run;
  try {
    const binary = options.binary === undefined ? findTmuxBinary(process.env.PATH) : options.binary;
    if (binary) {
      const panes = await execute(binary, ['list-panes', '-a', '-F', '#{pane_tty}']);
      if (panes.error) {
        if (typeof panes.error.code !== 'number' || panes.error.code === 0 || panes.error.killed || !noServer.test(panes.stderr)) return false;
      } else {
        const match = options.matches ?? ((targetFd, path) => {
          const target = fstatSync(targetFd), pane = statSync(path);
          return (target.dev === pane.dev && target.ino === pane.ino) || target.rdev === pane.rdev;
        });
        for (const path of panes.stdout.split('\n').filter(Boolean)) {
          if (!/^\/dev\/[A-Za-z0-9._/-]+$/.test(path) || match(fd, path)) return false;
        }
      }
    }
    let pid = options.pid ?? process.ppid;
    for (let depth = 0; pid > 1 && depth < 16; depth++) {
      const result = await execute('/bin/ps', ['-o', 'ppid=,comm=', '-p', String(pid)]);
      if (result.error) return false;
      const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(result.stdout);
      if (!match) return false;
      const name = basename(match[2]);
      if (name === 'tmux' || name === 'screen' || name === 'tmux: server') return false;
      const parent = Number(match[1]);
      if (parent === pid || parent < 1) return false;
      pid = parent;
    }
    return pid <= 1;
  } catch { return false; }
}

import * as pty from 'node-pty';
import { chmodSync, lstatSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/** npm can skip node-pty's install script, leaving its helper without the execute bit. */
export function ensureSpawnHelper(root = dirname(createRequire(import.meta.url).resolve('node-pty/package.json')),
  uid = process.getuid?.()): string[] {
  const repaired: string[] = [];
  for (const dir of [join('prebuilds', `darwin-${process.arch}`), join('build', 'Release')]) {
    const path = join(root, dir, 'spawn-helper');
    try {
      const info = lstatSync(path);
      if (!info.isFile() || info.uid !== uid || info.mode & 0o100) continue;
      chmodSync(path, (info.mode & 0o777) | 0o100);
      repaired.push(path);
    } catch { /* absent, or not ours to change */ }
  }
  return repaired;
}
let helperChecked = false;

export interface Terminal {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  closeMaster?(): void;
  onData(cb: (data: string) => void): unknown;
  onExit(cb: (event: { exitCode: number }) => void): unknown;
  pid?: number;
  fd?: number;
  process?: string;
  _pty?: string;
}

export interface SpawnSpec { file: string; args: string[]; env: Record<string, string>; cwd: string }

/** `session` tells programs in the shell which Latch tab they run in. */
export function loginShellSpec(session?: string): SpawnSpec {
  const env: Record<string, string> = {};
  for (const key of ['HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'TERM', 'LANG', 'LC_ALL']) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  env.TERM ||= 'xterm-256color';
  env.LATCH_SERVED_PTY = '1';
  if (session) env.LATCH_SESSION = session;
  return { file: process.env.SHELL || '/bin/sh', args: ['-l'], env, cwd: process.env.HOME || '/' };
}

export function createTerminal(spec: SpawnSpec = loginShellSpec()): Terminal {
  if (!helperChecked) { helperChecked = true; ensureSpawnHelper(); }
  const terminal = pty.spawn(spec.file, spec.args, {
    name: 'xterm-256color', cols: 80, rows: 24, cwd: spec.cwd,
    env: spec.env, encoding: null,
  }) as unknown as Terminal & { _socket: { destroy(): void }; _writeStream: { dispose(): void } };
  terminal.closeMaster = () => { terminal._socket.destroy(); terminal._writeStream.dispose(); };
  return terminal;
}

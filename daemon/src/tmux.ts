import { execFile as nodeExecFile, type ChildProcess } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { processStartTime } from './session-manager.js';
import type { SpawnSpec } from './pty.js';

export const validTmuxName = (name: unknown): name is string =>
  typeof name === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/.test(name);

export type Exec = (file: string, args: string[], options: {
  env: NodeJS.ProcessEnv; detached: boolean; encoding: 'utf8'; maxBuffer: number;
}, callback: (error: Error | null, stdout: string) => void) => ChildProcess;

export interface TmuxOptions {
  execFile?: Exec;
  env?: NodeJS.ProcessEnv;
  binary?: string;
  timeoutMs?: number;
}

export function findTmuxBinary(path: string | undefined): string | undefined {
  for (const dir of (path ?? '').split(':')) {
    if (!isAbsolute(dir)) continue;
    const file = join(dir, 'tmux');
    try { accessSync(file, constants.X_OK); return file; } catch { /* try next */ }
  }
  return undefined;
}

export class Tmux {
  private tail: Promise<void> = Promise.resolve();
  private readonly binary: string | undefined;
  private readonly env: NodeJS.ProcessEnv = {};
  constructor(private readonly options: TmuxOptions = {}) {
    const source = options.env ?? process.env;
    for (const key of ['HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'TERM', 'LANG', 'LC_ALL']) {
      if (source[key] !== undefined) this.env[key] = source[key];
    }
    this.binary = options.binary && isAbsolute(options.binary) ? options.binary : findTmuxBinary(source.PATH);
  }
  private run(args: string[]): Promise<string | undefined> {
    const run = () => new Promise<string | undefined>(resolve => {
      if (!this.binary) { resolve(undefined); return; }
      let child: ChildProcess | undefined;
      let done = false;
      let exited = false;
      let start: string | undefined;
      let timer: NodeJS.Timeout | undefined;
      const finish = (result?: string) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        resolve(result);
      };
      try {
        const exec = this.options.execFile ?? nodeExecFile as unknown as Exec;
        child = exec(this.binary, args, { env: { ...this.env }, detached: true,
          encoding: 'utf8', maxBuffer: 1024 * 1024 },
        (error, stdout) => { exited = true; finish(error ? undefined : stdout); });
        if (child.pid) void processStartTime(child.pid).then(value => { start = value; });
        if (!done) timer = setTimeout(() => {
          const pid = child?.pid;
          if (!exited && pid && start) void processStartTime(pid).then(current => {
            try { if (!exited && current && current === start) process.kill(pid, 'SIGKILL'); } catch { /* already exited */ }
          });
          finish();
        }, this.options.timeoutMs ?? 2000);
      } catch { finish(); }
    });
    const result = this.tail.then(run);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
  attachSpec(name: string): SpawnSpec {
    if (!validTmuxName(name) || !this.binary) throw new Error('Invalid tmux name or missing binary');
    return { file: this.binary, args: ['attach-session', '-E', '-f', 'ignore-size', '-t', `=${name}`],
      env: { ...this.env } as Record<string, string>, cwd: this.env.HOME || '/' };
  }
  async has(name: string): Promise<boolean> {
    return validTmuxName(name) && (await this.run(['has-session', '-t', `=${name}`])) !== undefined;
  }
  async clients(): Promise<Map<number, string> | undefined> {
    const output = await this.run(['list-clients', '-F', '#{client_pid}\t#{session_name}']);
    if (output === undefined) return undefined;
    const clients = new Map<number, string>();
    for (const line of output.split('\n')) {
      const match = /^(\d+)\t([^\n]*)$/.exec(line);
      if (match) clients.set(Number(match[1]), match[2]);
    }
    return clients;
  }
  async panes(): Promise<string[] | undefined> {
    const output = await this.run(['list-panes', '-a', '-F', '#{pane_tty}']);
    if (output === undefined) return undefined;
    const paths = output.split('\n').filter(Boolean);
    return paths.every(path => /^\/dev\/[A-Za-z0-9._/-]+$/.test(path)) ? paths : undefined;
  }
  async list(): Promise<string[] | undefined> {
    const output = await this.run(['list-sessions', '-F', '#{session_name}']);
    return output === undefined ? undefined : output.split('\n').filter(validTmuxName).slice(0, 64);
  }
}

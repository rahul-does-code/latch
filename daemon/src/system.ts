import { execFile, spawn } from 'node:child_process';

export interface RunResult { code: number | null; stdout: string; stderr: string; timedOut: boolean }
export type Run = (file: string, args: string[], options?: { timeoutMs?: number; env?: Record<string, string> }) => Promise<RunResult>;
/** Runs a program attached to the user's terminal, for example to let sudo ask for a password. */
export type Interactive = (file: string, args: string[]) => Promise<number | null>;

export const systemRun: Run = (file, args, options = {}) => new Promise(resolve => {
  execFile(file, args, {
    env: options.env ?? { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME ?? '/', LANG: 'C' },
    timeout: options.timeoutMs ?? 5000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, encoding: 'utf8',
  }, (error, stdout, stderr) => {
    const failure = error as (Error & { code?: number | string; killed?: boolean }) | null;
    resolve({
      code: !failure ? 0 : typeof failure.code === 'number' ? failure.code : null,
      stdout: String(stdout), stderr: String(stderr), timedOut: failure?.killed === true,
    });
  });
});

export const systemInteractive: Interactive = (file, args) => new Promise(resolve => {
  const child = spawn(file, args, { stdio: 'inherit' });
  child.once('error', () => resolve(null));
  child.once('exit', code => resolve(code));
});

export const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

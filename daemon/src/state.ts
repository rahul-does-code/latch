import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { uptime } from 'node:os';
import { join } from 'node:path';

/**
 * What `latch connect` changed on this Mac, so it can be undone after a crash.
 * Any process running as the user can edit this file. It therefore only ever enables actions that
 * reduce access, and each one is checked against the live system first.
 */
export interface State {
  v: 1;
  bootTime: number;
  port: number;
  httpsPort: number;
  tailscaleOwned: boolean;
  servePublished: boolean;
  lidChanged: boolean;
}

export const bootTime = () => Math.round(Date.now() / 1000 - uptime());
export const sameBoot = (state: State, now = bootTime()) => Math.abs(state.bootTime - now) < 120;
const statePath = (dir: string) => join(dir, 'state.json');
const port = (value: unknown) => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;

function valid(value: unknown): value is State {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  return Object.keys(s).sort().join(',') === 'bootTime,httpsPort,lidChanged,port,servePublished,tailscaleOwned,v' &&
    s.v === 1 && Number.isFinite(s.bootTime) && port(s.port) && port(s.httpsPort) &&
    [s.tailscaleOwned, s.servePublished, s.lidChanged].every(item => typeof item === 'boolean');
}

export function readState(dir: string): State | 'corrupt' | undefined {
  let fd: number;
  try { fd = openSync(statePath(dir), constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : 'corrupt'; }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || (info.mode & 0o7777) !== 0o600 || info.size > 4096) return 'corrupt';
    const value: unknown = JSON.parse(readFileSync(fd, 'utf8'));
    return valid(value) ? value : 'corrupt';
  } catch { return 'corrupt'; }
  finally { closeSync(fd); }
}

export function writeState(dir: string, state: State): void {
  const tmp = join(dir, `.state-${randomBytes(16).toString('hex')}`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, JSON.stringify(state)); fsyncSync(fd); } finally { closeSync(fd); }
  try { renameSync(tmp, statePath(dir)); }
  catch (error) { unlinkSync(tmp); throw error; }
}

export function clearState(dir: string): void {
  try { unlinkSync(statePath(dir)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

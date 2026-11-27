import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { constants, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface Device { id: string; hash: string; created: string; lastSeen: string; label: string }
export const home = () => process.env.LATCH_HOME || join(homedir(), '.latch');
export function hashToken(token: string): string {
  return createHash('sha256').update(Buffer.from(token, 'base64url')).digest('hex');
}

function checkMode(mode: number, expected: number) {
  if ((mode & 0o7777) !== expected) throw new Error('Unsafe device store permissions');
}

export class Store {
  path: string;
  constructor(public dir = home()) {
    try { mkdirSync(dir, { mode: 0o700 }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const info = lstatSync(dir);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Invalid store directory');
    checkMode(info.mode, 0o700);
    this.path = join(dir, 'devices.json');
    try {
      const fd = openSync(this.path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
        constants.O_NOFOLLOW, 0o600);
      try { writeFileSync(fd, '[]\n'); fsyncSync(fd); } finally { closeSync(fd); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    this.list();
  }
  list(): Device[] {
    const fd = openSync(this.path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) throw new Error('Invalid device store');
      checkMode(stat.mode, 0o600);
      const data: unknown = JSON.parse(readFileSync(fd, 'utf8'));
      if (!Array.isArray(data) || !data.every(validDevice)) throw new Error('Invalid device store');
      return data;
    } finally { closeSync(fd); }
  }
  save(devices: Device[]) {
    this.list();
    const tmp = join(this.dir, `.devices-${randomBytes(16).toString('hex')}`);
    let fd: number | undefined;
    try {
      fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
        constants.O_NOFOLLOW, 0o600);
      writeFileSync(fd, JSON.stringify(devices, null, 2));
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      renameSync(tmp, this.path);
      const dirfd = openSync(this.dir, constants.O_RDONLY | constants.O_NOFOLLOW);
      try { fsyncSync(dirfd); } finally { closeSync(dirfd); }
    } finally {
      if (fd !== undefined) closeSync(fd);
      try { unlinkSync(tmp); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
  add(label = 'Phone', id = randomBytes(16).toString('hex')) {
    const token = randomBytes(32).toString('base64url');
    const now = new Date().toISOString();
    const device = { id, hash: hashToken(token),
      created: now, lastSeen: now, label };
    this.save([...this.list(), device]);
    return { token, device };
  }
  authenticate(token: string): Device | undefined {
    const valid = /^[A-Za-z0-9_-]{43}$/.test(token) &&
      Buffer.from(token, 'base64url').toString('base64url') === token;
    const digest = Buffer.from(hashToken(valid ? token : ''), 'hex');
    const devices = this.list();
    let found: Device | undefined;
    for (const device of devices) {
      if (timingSafeEqual(digest, Buffer.from(device.hash, 'hex')) && valid) found = device;
    }
    if (found && Date.now() - Date.parse(found.lastSeen) > 60_000) {
      // Re-read just before writing so a concurrent revoke is not undone by this lastSeen update.
      const fresh = this.list();
      const current = fresh.find(d => d.id === found!.id);
      if (!current) return undefined;
      current.lastSeen = new Date().toISOString();
      this.save(fresh);
    }
    return found;
  }
  revoke(id: string) {
    const devices = this.list();
    const remaining = id === '--all' ? [] : devices.filter(device => device.id !== id);
    if (remaining.length === devices.length && id !== '--all') return false;
    this.save(remaining);
    return true;
  }
}

function validDevice(value: unknown): value is Device {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const d = value as Record<string, unknown>;
  return Object.keys(d).sort().join(',') === 'created,hash,id,label,lastSeen' &&
    typeof d.id === 'string' && /^[a-f0-9]{32}$/.test(d.id) &&
    typeof d.hash === 'string' && /^[a-f0-9]{64}$/.test(d.hash) &&
    typeof d.created === 'string' && typeof d.lastSeen === 'string' &&
    typeof d.label === 'string';
}

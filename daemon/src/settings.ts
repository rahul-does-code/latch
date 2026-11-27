import { randomBytes } from 'node:crypto';
import { constants, closeSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** `quiet`: pairing, a phone returning, and deliberate actions. `all`: every event. `off`: pairing only. */
export type NotificationLevel = 'quiet' | 'all' | 'off';
export interface Settings {
  /** How long an unused file link lasts. */
  linkMinutes: number | 'unlimited';
  notifications: NotificationLevel;
}
export const DEFAULT_SETTINGS: Settings = { linkMinutes: 2, notifications: 'quiet' };
/** A week. For longer, there is `unlimited`. */
export const MAX_LINK_MINUTES = 7 * 24 * 60;

export const validLinkMinutes = (value: unknown): value is Settings['linkMinutes'] => value === 'unlimited' ||
  (Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_LINK_MINUTES);
export const validLevel = (value: unknown): value is NotificationLevel =>
  value === 'quiet' || value === 'all' || value === 'off';

/** Read on each use, so changes apply to a running Latch. Anything unreadable or invalid means the default. */
export function readSettings(dir: string): Settings {
  let saved: Partial<Record<keyof Settings, unknown>> = {};
  try {
    const fd = openSync(join(dir, 'settings.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try { saved = JSON.parse(readFileSync(fd, 'utf8')) ?? {}; } finally { closeSync(fd); }
  } catch { /* defaults */ }
  return {
    linkMinutes: validLinkMinutes(saved.linkMinutes) ? saved.linkMinutes : DEFAULT_SETTINGS.linkMinutes,
    notifications: validLevel(saved.notifications) ? saved.notifications : DEFAULT_SETTINGS.notifications,
  };
}

export function writeSettings(dir: string, settings: Settings): void {
  const temporary = join(dir, `.settings-${randomBytes(16).toString('hex')}`);
  writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  renameSync(temporary, join(dir, 'settings.json'));
}

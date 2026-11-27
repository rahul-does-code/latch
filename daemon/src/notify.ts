import { execFile } from 'node:child_process';
import { AdminTerminal } from './terminal-write.js';
import type { NotificationLevel } from './settings.js';

/** A phone that has been silent this long is announced again when it connects. */
const AWAY_MS = 30 * 60_000;
const DELIBERATE = ['open-file', 'keep-awake', 'disconnect', 'unpair'];

export function createNotifier(adminTTY: number | AdminTerminal | undefined, options: {
  platform?: NodeJS.Platform; osascriptPath?: string; clock?: () => number;
  banner?: (line: string) => Promise<boolean>;
  /** Which events earn a banner. Every event does when this is not given. */
  level?: () => NotificationLevel;
  wall?: () => number;
} = {}) {
  const terminal = typeof adminTTY === 'number' ? new AdminTerminal(adminTTY) : adminTTY;
  let tail = Promise.resolve();
  let queued = 0;
  const banners = new Map<string, { time: number; skipped: number }>();
  const now = options.clock ?? (() => performance.now());
  // Wall-clock time, so that hours asleep count as time away.
  const wall = options.wall ?? Date.now;
  const seen = new Map<string, number>();
  return (event: string, id: string, peer: string, deviceId = id): Promise<boolean> => {
    if (queued >= 32) return Promise.resolve(false);
    queued++;
    const run = async (): Promise<boolean> => {
      const line = `Latch ${event}: ${id} (device ${deviceId}) from ${peer}`;
      const requiredTerminal = !!terminal && !terminal.gone;
      const ttyDelivered = requiredTerminal ? await terminal!.send(`${line}\n`) : false;
      if ((options.platform ?? process.platform) !== 'darwin') return ttyDelivered;
      const level = options.level?.() ?? 'all';
      const presence = `${deviceId} ${peer}`;
      const last = seen.get(presence);
      const wanted = level === 'all' || event === 'pair' || (level === 'quiet' && (DELIBERATE.includes(event) ||
        (event === 'attach' && (last === undefined || wall() - last >= AWAY_MS))));
      if (!wanted) {
        if (!requiredTerminal || ttyDelivered) seen.set(presence, wall());
        return requiredTerminal ? ttyDelivered : true;
      }
      const current = now();
      const previous = banners.get(deviceId);
      if (previous && current >= previous.time && current - previous.time < 2000) {
        if (requiredTerminal) {
          previous.skipped++;
          if (ttyDelivered) seen.set(presence, wall());
          return ttyDelivered;
        }
        await new Promise<void>(resolve => setTimeout(resolve, 2000 - (current - previous.time)));
      }
      const bannerLine = previous?.skipped ? `${line} (+${previous.skipped} more)` : line;
      const delivered = options.banner ? await options.banner(bannerLine).catch(() => false) : await new Promise<boolean>(resolve => {
        try {
          execFile(options.osascriptPath ?? '/usr/bin/osascript', ['-e',
            'on run argv\n display notification (item 1 of argv) with title "Latch"\nend run', bannerLine],
          { timeout: 2000 }, error => resolve(!error));
        } catch { resolve(false); }
      });
      if (delivered) banners.set(deviceId, { time: now(), skipped: 0 });
      const result = requiredTerminal ? ttyDelivered : delivered;
      if (result) seen.set(presence, wall());
      return result;
    };
    const result = tail.then(run, run);
    tail = result.then(() => { queued--; }, () => { queued--; });
    return result.catch(() => false);
  };
}

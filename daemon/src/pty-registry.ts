import { fstatSync, statSync } from 'node:fs';
import { isatty } from 'node:tty';

// SessionManager must register a complete, live list before pairing is enabled.
const providers = new Set<() => readonly (string | number)[] | Promise<readonly (string | number)[]>>();
export function registerPtyRegistry(list: () => readonly (string | number)[] | Promise<readonly (string | number)[]>): () => void {
  providers.add(list);
  return () => { providers.delete(list); };
}
export async function isAdminTty(fd: number, uid = process.getuid?.()): Promise<boolean> {
  try {
    if (!providers.size || uid === undefined || !isatty(fd)) return false;
    const target = fstatSync(fd);
    if (!target.isCharacterDevice() || target.uid !== uid) return false;
    const items = (await Promise.all([...providers].map(provider => provider()))).flat();
    return items.every(item => {
      const stat = typeof item === 'number' ? fstatSync(item) : statSync(item);
      return (stat.dev !== target.dev || stat.ino !== target.ino) &&
        stat.rdev !== target.rdev;
    });
  } catch { return false; }
}

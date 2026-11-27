import { createRequire } from 'node:module';
import { AdminTerminal } from './terminal-write.js';

const qr = createRequire(import.meta.url)('qrcode-terminal') as {
  generate(value: string, options: { small: boolean }, cb: (image: string) => void): void;
};
const imageFor = (value: string) => { let image = ''; qr.generate(value, { small: true }, value => { image = value; }); return image; };
const queues = new WeakMap<AdminTerminal, Promise<unknown>>();
export const TOO_SMALL = 'Terminal too small for the QR code: enlarge the window and try again';

export function displayPairing(terminal: AdminTerminal, origin: string,
  size: { columns?: number; rows?: number },
  open: (onEnd: () => void) => { secret: string; code: string }, close: () => void,
  hint = ''): Promise<boolean> {
  const previous = queues.get(terminal) ?? Promise.resolve();
  const result = previous.then(() => draw(terminal, origin, size, open, close, hint));
  queues.set(terminal, result.catch(() => false));
  return result;
}
async function draw(terminal: AdminTerminal, origin: string, size: { columns?: number; rows?: number },
  open: (onEnd: () => void) => { secret: string; code: string }, close: () => void,
  hint: string): Promise<boolean> {
  const sample = imageFor(`${origin}/#s=${'a'.repeat(43)}`);
  const lines = sample.replace(/\n$/, '').split('\n');
  if (size.columns === undefined || size.rows === undefined ||
      size.columns < Math.max(...lines.map(line => [...line].length)) + 2 ||
      size.rows < lines.length + (hint ? 7 : 6)) {
    await terminal.send(`${TOO_SMALL}\n`);
    return false;
  }
  const { secret, code } = open(() => { void terminal.send('\x1b[2J\x1b[H\x1b[?1049l'); });
  const image = imageFor(`${origin}/#s=${secret}`);
  const ok = await terminal.send(`\x1b[?1049h\x1b[2J\x1b[H${image}\nPairing code: ${code.slice(0, 3)}-${code.slice(3)}\nScan the QR code, then enter the pairing code.\n${hint ? `${hint}\n` : ''}`);
  if (!ok) close();
  return ok;
}

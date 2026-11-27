import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, sep } from 'node:path';
import { MAX_FILE, type FileKind } from './protocol.js';

/** A refusal whose message is safe to show to the person who ran `latch open`. */
export class ShowRefused extends Error {}
/** An open, checked file. Whoever holds it must close `fd`. */
export interface ShareFile { fd: number; name: string; size: number; kind: FileKind; mime: string }

const MAX_OFFERS = 8;

function classify(head: Buffer): { kind: FileKind; mime: string } | undefined {
  const at = (offset: number, text: string) => head.toString('latin1', offset, offset + text.length) === text;
  const image = (mime: string) => ({ kind: 'image' as const, mime });
  if (at(0, '\x89PNG\r\n\x1a\n')) return image('image/png');
  if (at(0, '\xff\xd8\xff')) return image('image/jpeg');
  if (at(0, 'GIF87a') || at(0, 'GIF89a')) return image('image/gif');
  if (at(0, 'RIFF') && at(8, 'WEBP')) return image('image/webp');
  if (at(4, 'ftyp') && ['heic', 'heix', 'mif1'].some(brand => at(8, brand))) return image('image/heic');
  if (at(4, 'ftyp') && at(8, 'avif')) return image('image/avif');
  if (at(0, '%PDF-')) return { kind: 'pdf', mime: 'application/pdf' };
  // Everything readable, including HTML and SVG, is only ever shown as plain text.
  if (!head.includes(0)) return { kind: 'text', mime: 'text/plain' };
  return undefined;
}

/**
 * Opens a file for the phone. It must be a regular file that really lives inside the home folder.
 * The returned descriptor pins the checked file, so later changes to the path cannot redirect it.
 */
export function openShareFile(path: string, home = homedir()): ShareFile {
  if (!isAbsolute(path)) throw new ShowRefused('Latch needs the full path of the file.');
  let fd: number | undefined;
  try {
    const root = realpathSync.native(home);
    const real = realpathSync.native(path);
    if (!real.startsWith(root + sep)) throw new ShowRefused('Latch only shows files inside your home folder, and this one is outside your home folder.');
    const regular = (info: Stats) => {
      if (!info.isFile()) throw new ShowRefused('Only regular files can be shown.');
      if (info.size > MAX_FILE) throw new ShowRefused('That file is larger than 25 MB.');
    };
    // Checked before opening, so a pipe or device is never opened at all.
    regular(lstatSync(real));
    fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    regular(info);
    // A folder swapped for a link between the check and the open would change one of these.
    const again = lstatSync(real);
    if (realpathSync.native(real) !== real || again.ino !== info.ino || again.dev !== info.dev) {
      throw new ShowRefused('That file changed while Latch was checking it. Try again.');
    }
    const head = Buffer.alloc(Math.min(info.size, 64 * 1024));
    const type = classify(head.subarray(0, readSync(fd, head, 0, head.length, 0)));
    if (!type) throw new ShowRefused('Latch can show images, PDFs and text files only.');
    const name = basename(real).replace(/[\x00-\x1f\x7f-\x9f‎‏‪-‮⁦-⁩]/g, '').slice(0, 255) || 'file';
    const file = { fd, name, size: info.size, ...type };
    fd = undefined;
    return file;
  } catch (error) {
    if (error instanceof ShowRefused) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new ShowRefused('No such file.');
    throw new ShowRefused('Latch could not read that file. Check its permissions, and whether macOS allows your terminal to open that folder.');
  } finally { if (fd !== undefined) closeSync(fd); }
}

type Offer = { deviceId: string; file: ShareFile; deadline?: bigint; timer?: NodeJS.Timeout };

/** One-time download links, held in memory only. */
export class FileOffers {
  private offers = new Map<string, Offer>();
  constructor(private clock: () => bigint = process.hrtime.bigint) {}
  get size() { return this.offers.size; }
  /** Takes ownership of the descriptor. Without a lifetime the link lasts until used or Latch quits. */
  add(deviceId: string, file: ShareFile, lifetimeMs?: number): string {
    while (this.offers.size >= MAX_OFFERS) this.remove(this.offers.keys().next().value!);
    const id = randomBytes(32).toString('base64url');
    const offer: Offer = { deviceId, file };
    if (lifetimeMs !== undefined) {
      offer.timer = setTimeout(() => this.remove(id), lifetimeMs);
      offer.timer.unref();
      offer.deadline = this.clock() + BigInt(lifetimeMs) * 1_000_000n;
    }
    this.offers.set(id, offer);
    return id;
  }
  /** Uses up the link. The caller now owns the descriptor. A different device cannot use it up. */
  take(id: string, deviceId: string): ShareFile | undefined {
    const offer = this.offers.get(id);
    if (!offer || offer.deviceId !== deviceId) return undefined;
    if (this.expired(offer)) { this.remove(id); return undefined; }
    this.offers.delete(id);
    clearTimeout(offer.timer);
    return offer.file;
  }
  /** Unused, unexpired links for a device. */
  pending(deviceId: string): [string, ShareFile][] {
    return [...this.offers].filter(([, offer]) => offer.deviceId === deviceId && !this.expired(offer))
      .map(([id, offer]) => [id, offer.file]);
  }
  drop(matches: (deviceId: string) => boolean = () => true) {
    for (const [id, offer] of this.offers) if (matches(offer.deviceId)) this.remove(id);
  }
  private expired(offer: Offer) { return offer.deadline !== undefined && this.clock() >= offer.deadline; }
  private remove(id: string) {
    const offer = this.offers.get(id);
    if (!offer) return;
    this.offers.delete(id);
    clearTimeout(offer.timer);
    try { closeSync(offer.file.fd); } catch { /* already closed */ }
  }
}

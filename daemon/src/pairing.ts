import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export function formatCode(value: number): string {
  return value.toString().padStart(6, '0');
}

function digest(secret: string | Buffer, code: string | Buffer): Buffer {
  return createHash('sha256').update(secret).update(Buffer.from([0])).update(code).digest();
}

export class Pairing {
  private window?: { secret: Buffer; code: Buffer; deadline: bigint; failures: number };
  private timer?: NodeJS.Timeout;
  private onEnd?: () => void;

  constructor(private clock: () => bigint = process.hrtime.bigint) {}

  get isOpen() { return !!this.window; }

  open(onEnd?: () => void) {
    this.close();
    const secret = randomBytes(32).toString('base64url');
    const code = formatCode(randomInt(1_000_000));
    this.window = { secret: Buffer.from(secret), code: Buffer.from(code), deadline: this.clock() + 120_000_000_000n, failures: 0 };
    this.onEnd = onEnd;
    this.timer = setTimeout(() => this.close(), 120_000);
    this.timer.unref();
    return { secret, code };
  }

  close() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.window) {
      this.window.secret.fill(0);
      this.window.code.fill(0);
      this.window = undefined;
      const end = this.onEnd;
      this.onEnd = undefined;
      end?.();
    }
  }

  attempt(body: unknown): boolean {
    const win = this.window;
    if (!win || this.clock() >= win.deadline) {
      this.close();
      return false;
    }
    const value = body && typeof body === 'object' ? body as Record<string, unknown> : {};
    const secret = typeof value.secret === 'string' ? value.secret : '';
    const code = typeof value.code === 'string' ? value.code : '';
    const match = timingSafeEqual(digest(secret, code), digest(win.secret, win.code));
    const valid = match && /^[A-Za-z0-9_-]{43}$/.test(secret) && /^\d{6}$/.test(code);
    if (valid || ++win.failures >= 5) this.close();
    return valid;
  }
}

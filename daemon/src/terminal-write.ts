import { write } from 'node:fs';

export class AdminTerminal {
  gone = false;
  constructor(readonly fd: number, private readonly writer: typeof write = write) {}
  private tail: Promise<unknown> = Promise.resolve();
  send(text: string): Promise<boolean> {
    const result = this.tail.then(() => this.write(text));
    this.tail = result.catch(() => false);
    return result;
  }
  private async write(text: string): Promise<boolean> {
    if (this.gone) return false;
    const data = Buffer.from(text);
    return new Promise(resolve => {
      let done = false;
      const finish = (ok: boolean) => { if (!done) { done = true; clearTimeout(timer); resolve(ok); } };
      const timer = setTimeout(() => finish(false), 1000);
      const next = (offset: number) => {
        if (done) return;
        try {
          this.writer(this.fd, data, offset, data.length - offset, null, (error, count) => {
            if (done) return;
            if (error) {
              if ((error as NodeJS.ErrnoException).code === 'EAGAIN') { setTimeout(() => next(offset), 5); return; }
              if (['EIO', 'EBADF', 'ENXIO'].includes((error as NodeJS.ErrnoException).code ?? '')) this.gone = true;
              finish(false); return;
            }
            if (!count) { finish(false); return; }
            if (offset + count === data.length) finish(true); else next(offset + count);
          });
        } catch (error) {
          if (['EIO', 'EBADF', 'ENXIO'].includes((error as NodeJS.ErrnoException).code ?? '')) this.gone = true;
          finish(false);
        }
      };
      next(0);
    });
  }
}

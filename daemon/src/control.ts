import { chmodSync } from 'node:fs';
import { createConnection, createServer, type Server } from 'node:net';
import type { Store } from './store.js';

export interface ControlHandlers {
  status: () => object;
  /** Resolves to an error message, or undefined once a pairing window is on screen. */
  pair: () => Promise<string | undefined>;
  store: Store;
  revoke: (id: string) => boolean;
  stop?: (mode: 'keep' | 'drop', report: (line: string) => void) => Promise<boolean>;
  lid?: () => Promise<boolean>;
  /** Sends a file to a phone. `session` is the Latch tab that asked, if any. */
  open?: (path: string, session?: string) => Promise<object>;
}

/** One JSON command per connection on a socket only this user can open. */
export function controlServer(handlers: ControlHandlers): Server {
  return createServer({ allowHalfOpen: true }, socket => {
    let input = '';
    let handled = false;
    socket.setTimeout(5000, () => socket.destroy());
    socket.on('error', () => {});
    const send = (value: object) => { if (!socket.destroyed) socket.write(`${JSON.stringify(value)}\n`); };
    const end = (value: object) => { if (!socket.destroyed) socket.end(`${JSON.stringify(value)}\n`); };
    socket.on('data', async chunk => {
      if (handled) { socket.destroy(); return; }
      input += chunk.toString();
      if (Buffer.byteLength(input) > 4096) { socket.destroy(); return; }
      if (!input.includes('\n')) return;
      handled = true;
      try {
        const request = JSON.parse(input.slice(0, input.indexOf('\n')));
        input = '';
        const keys = Object.keys(request).sort().join(',');
        const only = (command: string) => request.command === command && keys === 'command';
        if (only('pair')) {
          const error = await handlers.pair();
          end(error ? { error } : { ok: true });
        } else if (only('status')) end({ pid: process.pid, ...handlers.status() });
        else if (only('devices')) end({ devices: handlers.store.list().map(({ hash: _hash, ...device }) => device) });
        else if (request.command === 'revoke' && keys === 'command,id' && typeof request.id === 'string') {
          end(handlers.revoke(request.id) ? { done: true } : { error: 'Device not found' });
        } else if (request.command === 'stop' && keys === 'command,mode' && ['keep', 'drop'].includes(request.mode)) {
          if (!handlers.stop) { end({ error: 'This daemon was started with `latch start`. Stop it with Ctrl-C, or run `latch uninstall-agent`.' }); return; }
          // Dropping can take longer than the idle limit for a request.
          socket.setTimeout(90_000);
          const ok = await handlers.stop(request.mode, line => send({ report: line }));
          end({ done: true, ok });
        } else if (request.command === 'open' && handlers.open &&
            (keys === 'command,path' || keys === 'command,path,session') &&
            typeof request.path === 'string' && request.path &&
            (request.session === undefined || (typeof request.session === 'string' && /^[0-9a-f]{32}$/.test(request.session)))) {
          // Opening a file waits for the Mac notification.
          socket.setTimeout(15_000);
          try { end({ ok: true, ...await handlers.open(request.path, request.session) }); }
          catch (error) { end({ error: error instanceof Error ? error.message : 'Latch could not send the file' }); }
        } else if (only('lid') && handlers.lid) end({ done: true, lid: await handlers.lid() });
        else end({ error: 'Invalid command' });
      } catch { end({ error: 'Invalid request' }); }
    });
  });
}

export async function listenControl(server: Server, path: string): Promise<void> {
  const previousMask = process.umask(0o077);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => { server.off('error', reject); chmodSync(path, 0o600); resolve(); });
    });
  } finally { process.umask(previousMask); }
}

export const notRunning = (error: unknown) =>
  ['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException)?.code ?? '');

export function controlRequest(path: string, request: object, onReport: (line: string) => void = () => {},
  timeoutMs = 10_000): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let pending = '';
    let settled = false;
    const fail = (error: Error) => { if (!settled) { settled = true; socket.destroy(); reject(error); } };
    socket.setTimeout(timeoutMs, () => fail(new Error('Latch did not answer in time')));
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on('error', fail);
    socket.on('close', () => fail(new Error('Latch closed the connection without answering')));
    socket.on('data', chunk => {
      pending += chunk.toString();
      for (let newline = pending.indexOf('\n'); newline >= 0 && !settled; newline = pending.indexOf('\n')) {
        try {
          const value = JSON.parse(pending.slice(0, newline));
          pending = pending.slice(newline + 1);
          if (typeof value.report === 'string') { onReport(value.report); continue; }
          settled = true; socket.end();
          if (value.error) reject(new Error(String(value.error))); else resolve(value);
        } catch (error) { fail(error as Error); }
      }
    });
  });
}

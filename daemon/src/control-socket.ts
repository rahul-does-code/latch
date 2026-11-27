import { lstatSync, unlinkSync } from 'node:fs';
import { createConnection } from 'node:net';

export async function clearStaleControlSocket(path: string): Promise<void> {
  let before;
  try { before = lstatSync(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!before.isSocket() || before.uid !== process.getuid?.()) throw new Error('Unsafe control socket path');
  const result = await new Promise<'stale' | { pid?: number }>((resolve, reject) => {
    const socket = createConnection(path);
    let connected = false; let pending = '';
    const deadline = setTimeout(() => { socket.destroy(); if (connected) resolve({}); else reject(new Error('Control socket connection timed out')); }, 500);
    socket.once('close', () => clearTimeout(deadline));
    socket.once('connect', () => { connected = true; socket.write('{"command":"status"}\n'); });
    socket.on('data', chunk => {
      pending += chunk.toString();
      if (pending.length > 4096 || pending.includes('\n')) {
        let pid: number | undefined;
        try { const value = JSON.parse(pending.split('\n')[0]); if (Number.isSafeInteger(value.pid) && value.pid > 0) pid = value.pid; } catch { /* older daemon */ }
        socket.destroy(); resolve({ pid });
      }
    });
    socket.once('end', () => resolve({}));
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (connected) resolve({});
      else if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') resolve('stale');
      else reject(error);
    });
  });
  if (result !== 'stale') throw new Error(`Latch is already running (control socket active${result.pid ? `, pid ${result.pid}` : ''})`);
  let after;
  try { after = lstatSync(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!after.isSocket() || after.uid !== before.uid || after.dev !== before.dev || after.ino !== before.ino)
    throw new Error('Control socket changed during startup');
  unlinkSync(path);
}

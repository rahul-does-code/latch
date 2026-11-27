export type Choice = 'keep' | 'lid' | 'drop' | 'cancel';

export function menuText(tailscaleWillStop: boolean, lidOn: boolean): string {
  return `
How do you want to stop?
  k  Keep this Mac awake, so you can reconnect later${lidOn ? ' (lid may be closed)' : ' (leave the lid open)'}
${lidOn ? '' : '  l  Keep awake with the lid closed (uses more battery)\n'}  d  Disconnect: quit Latch, end its shells, unpublish it${tailscaleWillStop ? ', and turn Tailscale off' : ''}
  c  Cancel
Press a key (Ctrl-C again disconnects): `;
}

export interface Keys {
  isTTY?: boolean; setRawMode?: (raw: boolean) => unknown;
  on: (event: string, listener: (value?: any) => void) => unknown;
  off: (event: string, listener: (value?: any) => void) => unknown;
  resume: () => unknown; pause: () => unknown;
}

/** One key from the terminal, or undefined if the terminal goes away. */
export function readKey(input: Keys, signal?: AbortSignal): Promise<string | undefined> {
  return new Promise(resolve => {
    const finish = (value?: string) => {
      input.off('data', data); input.off('end', gone); input.off('error', gone);
      signal?.removeEventListener('abort', gone);
      try { input.setRawMode?.(false); } catch { /* terminal closed */ }
      input.pause(); resolve(value);
    };
    const data = (chunk?: Buffer) => finish(chunk?.toString().slice(0, 1));
    const gone = () => finish(undefined);
    if (signal?.aborted) { resolve(undefined); return; }
    try { input.setRawMode?.(true); } catch { resolve(undefined); return; }
    input.on('data', data); input.on('end', gone); input.on('error', gone);
    signal?.addEventListener('abort', gone, { once: true });
    input.resume();
  });
}

export async function askChoice(input: Keys, print: (text: string) => void, text: string, lidOn: boolean,
  signal?: AbortSignal): Promise<Choice | undefined> {
  print(text);
  for (;;) {
    const key = await readKey(input, signal);
    if (key === undefined) return undefined;
    if (key === '\x03') return 'drop';
    if (key === '\x1b') return 'cancel';
    const choice = ({ k: 'keep', d: 'drop', c: 'cancel', ...(lidOn ? {} : { l: 'lid' }) } as Record<string, Choice>)[key.toLowerCase()];
    if (choice) return choice;
  }
}

export async function confirm(input: Keys, print: (text: string) => void, question: string,
  signal?: AbortSignal): Promise<boolean> {
  print(`${question} [y/N] `);
  return (await readKey(input, signal))?.toLowerCase() === 'y';
}

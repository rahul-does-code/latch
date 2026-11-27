import { readKey, type Keys } from './menu.js';

export const mainMenuText = (canPair: boolean) => `
Latch menu
${canPair ? '  p  Pair a phone\n' : ''}  s  Stop (or press Ctrl-C)
Choose: `;

export interface SessionMenuDeps {
  input: Keys;
  print: (text: string) => void;
  canPair: () => boolean;
  /** True while a pairing code is on screen. */
  pairing: () => boolean;
  showPairing: () => Promise<string | undefined>;
  closePairing: () => void;
  /** Asks how to stop. Resolves early if `signal` aborts. */
  askStop: (signal: AbortSignal) => Promise<void>;
}

/** The keys `latch connect` listens for while it runs. */
export class SessionMenu {
  private waiting?: AbortController;
  private ended = false;
  private interrupted = false;
  constructor(private deps: SessionMenuDeps) {}

  /** Call when a pairing code appears or goes away, so that the screen is redrawn. */
  changed() { this.waiting?.abort(); }

  /** Ctrl-C that arrived as a signal. False if the menu is not waiting for a key. */
  interrupt(): boolean {
    if (!this.waiting || this.waiting.signal.aborted) return false;
    this.interrupted = true;
    this.waiting.abort();
    return true;
  }

  /** Stops reading keys and gives the terminal back. */
  end() { this.ended = true; this.waiting?.abort(); }

  /** Returns when `end` is called or the terminal goes away. */
  async run(): Promise<void> {
    const { deps } = this;
    let redraw = true;
    while (!this.ended) {
      this.waiting = new AbortController();
      const { signal } = this.waiting;
      const pairing = deps.pairing();
      if (!pairing && redraw) deps.print(mainMenuText(deps.canPair()));
      redraw = false;
      let key = await readKey(deps.input, signal);
      if (this.interrupted) { this.interrupted = false; key = '\x03'; }
      if (this.ended) break;
      if (key === undefined) {
        if (!signal.aborted) break;
        redraw = true;
        continue;
      }
      if (pairing) {
        deps.closePairing();
        redraw = true;
        if (key !== '\x03') continue;
      }
      const choice = key.toLowerCase();
      if (choice === 'p' && deps.canPair()) {
        deps.print('\n');
        const error = await deps.showPairing();
        if (error) deps.print('The QR code could not be shown. Enlarge this window, then press p again.\n');
        redraw = true;
      } else if (key === '\x03' || choice === 's') {
        this.waiting = new AbortController();
        deps.print('\n');
        await deps.askStop(this.waiting.signal);
        redraw = true;
      }
    }
    this.waiting = undefined;
  }
}

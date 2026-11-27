import { releaseLid, type LidDeps } from './power.js';
import { clearState, sameBoot, writeState, type State } from './state.js';
import { LatchError, type Tailscale } from './tailscale.js';
import type { Run } from './system.js';

export interface UndoDeps {
  dir: string; run: Run; tailscale?: Tailscale; report: (line: string) => void;
  /** Runs after Latch is unpublished and before Tailscale is disconnected. */
  between?: () => Promise<void>;
  lid?: Partial<LidDeps>;
}

export function describe(error: unknown): string {
  if (error instanceof LatchError) return error.fix ? `${error.message} ${error.fix}` : error.message;
  return error instanceof Error ? error.message : String(error);
}

/**
 * Reverses what `latch connect` changed. Every step is attempted even if an earlier one fails, and
 * whatever could not be undone stays recorded for the next run.
 */
export async function undo(state: State, deps: UndoDeps): Promise<boolean> {
  const left = { ...state };
  let ok = true;
  const step = async (action: () => Promise<void>) => {
    try { await action(); } catch (error) { ok = false; deps.report(describe(error)); }
  };
  const tailscale = () => {
    if (!deps.tailscale) throw new LatchError('Tailscale was not found, so it was not changed.');
    return deps.tailscale;
  };
  if (state.servePublished) await step(async () => {
    const { dnsName } = await tailscale().status();
    const result = await tailscale().serveOff(dnsName, state.httpsPort, state.port);
    deps.report(result === 'removed' ? 'Removed the Tailscale Serve entry.' :
      result === 'absent' ? 'The Tailscale Serve entry was already gone.' :
        'Left Tailscale Serve alone: the entry is no longer the one Latch made.');
    left.servePublished = false;
  });
  if (deps.between) await step(deps.between);
  if (state.tailscaleOwned) await step(async () => {
    // After a restart, Latch can no longer claim it was the one that turned Tailscale on.
    if (sameBoot(state) && (await tailscale().status()).backend === 'Running') {
      await tailscale().down();
      deps.report('Disconnected Tailscale (Latch had turned it on).');
    }
    left.tailscaleOwned = false;
  });
  if (state.lidChanged) await step(async () => {
    if (!await releaseLid({ run: deps.run, dir: deps.dir, ...deps.lid })) {
      throw new LatchError('Sleep is still disabled.', 'Run `sudo pmset -a disablesleep 0`.');
    }
    deps.report('Restored normal sleep.');
    left.lidChanged = false;
  });
  if (ok) clearState(deps.dir); else writeState(deps.dir, left);
  return ok;
}

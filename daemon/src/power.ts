import { closeSync, constants, openSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { delay, type Interactive, type Run } from './system.js';

const PMSET = '/usr/bin/pmset';
const SUDO = '/usr/bin/sudo';
export const BATTERY_FLOOR = 15;
export const LID_WARNING = `Closed-lid mode keeps this Mac running with the lid shut.
  * The battery drains faster.
  * The Mac can get hot. Do not put it in a bag or on soft bedding.
  * It switches itself off at ${BATTERY_FLOOR}% battery, and when Latch stops.
It needs your Mac password once.`;

/** 1 when macOS sleep is disabled, 0 when it is not, undefined when that cannot be read. */
export async function sleepDisabled(run: Run): Promise<0 | 1 | undefined> {
  const result = await run(PMSET, ['-g']);
  if (result.code !== 0 || !result.stdout.trim()) return undefined;
  const match = /^\s*SleepDisabled\s+(\S+)/m.exec(result.stdout);
  if (!match) return 0;
  return match[1] === '1' ? 1 : match[1] === '0' ? 0 : undefined;
}

/**
 * Runs as root under `sudo -b`. It is a constant: root never executes a file the user can write.
 * Arguments: watched pid, that process's start time, and the release file. Creating the release
 * file can only restore sleep, so it needs no privilege.
 */
export function watchdogScript(paths = { pmset: PMSET, ps: '/bin/ps' }): string {
  return `trap '' HUP INT QUIT TSTP
pid=$1; started=$2; release=$3
${paths.pmset} -a disablesleep 1 || exit 1
trap '${paths.pmset} -a disablesleep 0' EXIT
trap 'exit 0' TERM
exec </dev/null >/dev/null 2>&1
while :; do
  [ -e "$release" ] && break
  now=$(LC_ALL=C TZ=UTC ${paths.ps} -o lstart= -p "$pid" | /usr/bin/sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
  [ "$now" = "$started" ] || break
  batt=$(${paths.pmset} -g batt)
  case $batt in *"Battery Power"*)
    pct=$(printf '%s\\n' "$batt" | /usr/bin/sed -n 's/.*[^0-9]\\([0-9][0-9]*\\)%.*/\\1/p' | /usr/bin/head -n 1)
    [ -n "$pct" ] && [ "$pct" -le ${BATTERY_FLOOR} ] && break ;;
  esac
  /bin/sleep 2
done
`;
}

export const releasePath = (dir: string) => join(dir, 'lid-release');
const remove = (path: string) => {
  try { unlinkSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
};

export interface LidDeps { run: Run; dir: string; pause?: (ms: number) => Promise<void>; attempts?: number }

async function reaches(deps: LidDeps, wanted: 0 | 1): Promise<boolean> {
  for (let i = 0; i < (deps.attempts ?? 20); i++) {
    if (await sleepDisabled(deps.run) === wanted) return true;
    await (deps.pause ?? delay)(500);
  }
  return false;
}

export type LidResult = 'enabled' | 'already' | 'declined' | 'failed';

export async function enableLid(deps: LidDeps & { interactive: Interactive; pid: number;
  script?: string; beforeChange?: () => void }): Promise<LidResult> {
  const current = await sleepDisabled(deps.run);
  if (current === undefined) return 'failed';
  // Sleep was disabled by someone else. Leave it, and never turn it back on later.
  if (current === 1) return 'already';
  const started = (await deps.run('/bin/ps', ['-o', 'lstart=', '-p', String(deps.pid)],
    { env: { LC_ALL: 'C', TZ: 'UTC' } })).stdout.trim();
  if (!started) return 'failed';
  remove(releasePath(deps.dir));
  deps.beforeChange?.();
  const code = await deps.interactive(SUDO, ['-b', '/bin/sh', '-c', deps.script ?? watchdogScript(),
    'latch-watchdog', String(deps.pid), started, releasePath(deps.dir)]);
  if (code !== 0) return 'declined';
  if (await reaches(deps, 1)) return 'enabled';
  await releaseLid(deps);
  return 'failed';
}

/** Asks the watchdog to restore sleep. False means sleep is still disabled. */
export async function releaseLid(deps: LidDeps): Promise<boolean> {
  try { closeSync(openSync(releasePath(deps.dir), constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)); }
  catch { return false; }
  return reaches(deps, 0);
}

/** Repair after the watchdog was lost, for example after a power failure. */
export async function restoreLid(deps: LidDeps & { interactive: Interactive }): Promise<boolean> {
  const code = await deps.interactive(SUDO, [PMSET, '-a', 'disablesleep', '0']);
  return code === 0 && reaches(deps, 0);
}

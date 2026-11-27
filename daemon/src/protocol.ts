export interface SessionInfo {
  id: string; name: string; kind: 'native' | 'tmux'; createdAt: string; alive: boolean;
  cols: number; rows: number;
}
export type ClientMessage =
  | { t: 'auth'; token: string } | { t: 'hello' } | { t: 'list' }
  | { t: 'create'; name?: string } | { t: 'attach'; sid: string; lastSeq?: number }
  | { t: 'input'; sid: string; data: string } | { t: 'resize'; sid: string; cols: number; rows: number }
  | { t: 'close'; sid: string } | { t: 'rename'; sid: string; name: string }
  | { t: 'tmuxList' } | { t: 'import'; tmux: string; name?: string } | { t: 'unpair' }
  | { t: 'disconnect'; mode: StopMode };
/** keep: the Mac stays awake and reachable. drop: Latch disconnects and quits. */
export type StopMode = 'keep' | 'drop';
/** How the phone displays a shown file. HTML and SVG are always `text`. */
export type FileKind = 'image' | 'pdf' | 'text';
export const MAX_FILE = 25 * 1024 * 1024;
/** How long a one-time file link works unless `latch settings` says otherwise. */
export const OFFER_MS = 120_000;
export type ServerMessage =
  | { t: 'file'; id: string; name: string; size: number; kind: FileKind; mime: string }
  | { t: 'ready'; canDisconnect?: boolean; tailscaleWillStop?: boolean; lid?: boolean }
  | { t: 'closing'; mode: StopMode } | { t: 'unpaired' } | { t: 'sessions'; sessions: SessionInfo[] }
  | { t: 'output'; sid: string; seq: number; data: string }
  | { t: 'exit'; sid: string; code: number }
  | { t: 'error'; code: string; msg?: string }
  | { t: 'tmuxSessions'; names: string[] };
export const NO_SESSION: ServerMessage = { t: 'error', code: 'no_session', msg: 'No session' };
export const validName = (name: unknown): name is string =>
  typeof name === 'string' && /^[\x20-\x7e]{1,40}$/.test(name) && name.trim().length > 0;
export function validateClientFrame(value: unknown): value is ClientMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const m = value as Record<string, unknown>;
  const keys = (required: string[], optional: string[] = []) =>
    required.every(k => Object.hasOwn(m, k)) && Object.keys(m).every(k => required.includes(k) || optional.includes(k));
  const sid = () => typeof m.sid === 'string' && /^[0-9a-f]{32}$/i.test(m.sid);
  const dimension = (n: unknown) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 500;
  switch (m.t) {
    case 'auth': return keys(['t', 'token']) && typeof m.token === 'string';
    case 'hello': case 'list': case 'tmuxList': case 'unpair': return keys(['t']);
    case 'disconnect': return keys(['t', 'mode']) && (m.mode === 'keep' || m.mode === 'drop');
    case 'create': return keys(['t'], ['name']) && (!Object.hasOwn(m, 'name') || validName(m.name));
    case 'import': return keys(['t', 'tmux'], ['name']) && typeof m.tmux === 'string' &&
      (!Object.hasOwn(m, 'name') || validName(m.name));
    case 'attach': return keys(['t', 'sid'], ['lastSeq']) && sid() &&
      (!Object.hasOwn(m, 'lastSeq') || (Number.isSafeInteger(m.lastSeq) && (m.lastSeq as number) >= 0));
    case 'input': return keys(['t', 'sid', 'data']) && sid() && typeof m.data === 'string';
    case 'resize': return keys(['t', 'sid', 'cols', 'rows']) && sid() && dimension(m.cols) && dimension(m.rows);
    case 'close': return keys(['t', 'sid']) && sid();
    case 'rename': return keys(['t', 'sid', 'name']) && sid() && validName(m.name);
    default: return false;
  }
}

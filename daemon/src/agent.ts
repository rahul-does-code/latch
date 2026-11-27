import { execFile as nodeExecFile } from 'node:child_process';
import { constants, closeSync, mkdirSync, openSync, readSync, unlinkSync, writeFileSync, writeSync, statSync, realpathSync } from 'node:fs';
import { isatty } from 'node:tty';
import { join, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { validateOrigin } from './bind.js';

const label = 'com.latch.daemon';
type Exec = typeof nodeExecFile;
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
export function agentPlist(origin: string, port: number, node: string, entry: string): string {
  validateOrigin(origin);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !isAbsolute(node) || !isAbsolute(entry)) throw new Error('Invalid agent arguments');
  const args = [node, entry, 'start', '--origin', origin, '--port', String(port)];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>Label</key><string>${label}</string>\n<key>ProgramArguments</key><array>\n${args.map(a => `<string>${xml(a)}</string>`).join('\n')}\n</array>\n<key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string><key>TERM</key><string>xterm-256color</string></dict>\n<key>RunAtLoad</key><true/>\n</dict></plist>\n`;
}
export interface AgentOptions { home?: string; uid?: number; tty?: number; exec?: Exec; node?: string; entry: string; env?: NodeJS.ProcessEnv; isTTY?: (fd: number) => boolean; read?: typeof readSync; write?: typeof writeSync }
function run(exec: Exec, args: string[]) {
  return new Promise<void>((resolve, reject) => exec('/bin/launchctl', args, { env: {}, timeout: 5000 }, (error, _stdout, stderr) => error ? reject(Object.assign(error, { stderr: String(stderr ?? '') })) : resolve()));
}
export async function installAgent(origin: string, port: number, opts: AgentOptions) {
  const uid = opts.uid ?? process.getuid?.();
  if (!uid || (opts.env ?? process.env).LATCH_SERVED_PTY) throw new Error('Admin TTY required');
  const resolveFile = (path: string) => {
    if (!isAbsolute(path)) throw new Error('Agent executable paths must be absolute');
    const resolved = realpathSync(path);
    if (!statSync(resolved).isFile()) throw new Error('Agent executable must be a file');
    return resolved;
  };
  const node = resolveFile(opts.node ?? process.execPath);
  const entry = resolveFile(opts.entry);
  if (entry.endsWith('.ts')) throw new Error('Install Latch with ./install.sh first; a startup agent cannot run from source.');
  const plist = agentPlist(origin, port, node, entry);
  const tty = opts.tty ?? openSync('/dev/tty', constants.O_RDWR | constants.O_NOCTTY);
  try {
    if (!(opts.isTTY ?? isatty)(tty)) throw new Error('Admin TTY required');
    (opts.write ?? writeSync)(tty, `${plist}Install this LaunchAgent? [y/N] `);
    const bytes = Buffer.alloc(1); let answer = '';
    while (answer.length < 32 && (opts.read ?? readSync)(tty, bytes, 0, 1, null) === 1 && bytes[0] !== 10) answer += bytes.toString();
    if (!/^y(?:es)?\r?$/i.test(answer)) throw new Error('Installation cancelled');
    const dir = join(opts.home ?? homedir(), 'Library', 'LaunchAgents');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, `${label}.plist`);
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { writeFileSync(fd, plist); } finally { closeSync(fd); }
    try { await run(opts.exec ?? nodeExecFile, ['bootstrap', `gui/${uid}`, path]); }
    catch (error) { unlinkSync(path); throw error; }
  } finally { if (opts.tty === undefined) closeSync(tty); }
}
export async function uninstallAgent(opts: AgentOptions) {
  const uid = opts.uid ?? process.getuid?.();
  if (!uid) throw new Error('Latch must not run as root');
  try { await run(opts.exec ?? nodeExecFile, ['bootout', `gui/${uid}/${label}`]); }
  catch (error) {
    const detail = `${error instanceof Error ? error.message : ''} ${(error as { stderr?: string })?.stderr ?? ''}`;
    if (!/not loaded|no such (?:process|service)/i.test(detail)) throw new Error(`Bootout failed; plist retained: ${detail}`);
  }
  unlinkSync(join(opts.home ?? homedir(), 'Library', 'LaunchAgents', `${label}.plist`));
}

import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync } from 'node:fs';
import { isatty } from 'node:tty';

// Resolve the controlling terminal to its real device, not the /dev/tty alias.
export function captureAdminTty(stdoutFd = 1): number | undefined {
  let fd: number | undefined;
  try {
    if (!isatty(stdoutFd)) return undefined;
    const tty = execFileSync('/usr/bin/tty', [], {
      stdio: [stdoutFd, 'pipe', 'ignore'], encoding: 'utf8', timeout: 2000,
    }).trim();
    const controlling = execFileSync('/bin/ps', ['-o', 'tty=', '-p', String(process.pid)], {
      stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 2000,
    }).trim().replace(/^\/dev\//, '');
    if (!/^\/dev\/[A-Za-z0-9/_-]+$/.test(tty) || tty.slice(5) !== controlling) return undefined;
    fd = openSync(tty, constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NOCTTY | constants.O_NONBLOCK);
    const captured = fstatSync(fd);
    const stdout = fstatSync(stdoutFd);
    if (!isatty(fd) || !captured.isCharacterDevice() || captured.uid !== process.getuid?.() ||
        captured.dev !== stdout.dev || captured.ino !== stdout.ino || captured.rdev !== stdout.rdev) {
      closeSync(fd);
      return undefined;
    }
    return fd;
  } catch {
    if (fd !== undefined) closeSync(fd);
    return undefined;
  }
}

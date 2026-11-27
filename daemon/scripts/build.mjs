// Compiles the daemon and bundles the phone app into daemon/dist, ready to install.
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const daemon = fileURLToPath(new URL('..', import.meta.url));
const app = join(daemon, '..', 'dist');
const out = join(daemon, 'dist');
if (!existsSync(join(app, 'index.html'))) {
  console.error('Build the phone app first: run `npm run build` in the repository root.');
  process.exit(1);
}
rmSync(out, { recursive: true, force: true });
const typescript = dirname(createRequire(import.meta.url).resolve('typescript/package.json'));
const { bin } = JSON.parse(readFileSync(join(typescript, 'package.json'), 'utf8'));
execFileSync(process.execPath, [join(typescript, bin.tsc), '-p', 'tsconfig.build.json'], { cwd: daemon, stdio: 'inherit' });
cpSync(app, join(out, 'ui'), { recursive: true });
cpSync(join(daemon, '..', 'LICENSE'), join(out, 'LICENSE'));
const cli = join(out, 'cli.js');
writeFileSync(cli, readFileSync(cli, 'utf8').replace(/^#!.*\n/, '#!/usr/bin/env node\n'));
chmodSync(cli, 0o755);
console.log('Built daemon/dist');

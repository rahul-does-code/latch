// Runs the real `latch connect` command with a stand-in for Tailscale. Used by tests only.
import { EventEmitter } from 'node:events';
import { appendFileSync } from 'node:fs';
import { connectCommand } from '../src/commands.js';
import { LatchServer } from '../src/server.js';
import { describe } from '../src/stop.js';
import { Tailscale } from '../src/tailscale.js';
import { fakeTailscale } from './fake-tailscale.js';

const log = process.env.HARNESS_LOG!;
const fake = fakeTailscale({ backend: process.env.HARNESS_BACKEND ?? 'Running' });
const run: typeof fake.run = async (file, args, options) => {
  if (file !== '/fake/tailscale') return { code: 1, stdout: '', stderr: '', timedOut: false };
  appendFileSync(log, `${args.join(' ')}\n`);
  return fake.run(file, args, options);
};
connectCommand(process.argv.slice(2), {
  platform: 'darwin', canSpawn: async () => true, run, interactive: async () => 1, uiDir: process.env.HARNESS_UI,
  tailscale: () => new Tailscale(run, '/fake/tailscale', async () => {}),
  overrides: { checkServe: async () => ({ matches: true }), notify: () => true,
    createServer: options => new LatchServer({ ...options, awake: args => {
      appendFileSync(log, `caffeinate ${args[0]}\n`);
      return Object.assign(new EventEmitter(), { kill: () => { appendFileSync(log, 'caffeinate stopped\n'); return true; } }) as any;
    } }) },
}).catch(error => { console.error(describe(error)); process.exitCode = 1; });

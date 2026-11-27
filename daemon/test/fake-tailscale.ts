import type { Run } from '../src/system.js';

export const DNS = 'mac.example.ts.net';
/** In-memory model of the Tailscale CLI. Records every command it is asked to run. */
export function fakeTailscale(initial: { backend?: string; serve?: any; upFails?: boolean; serveFails?: string;
  offFails?: boolean; downFails?: boolean } = {}) {
  const world = { backend: initial.backend ?? 'Running', serve: initial.serve ?? {}, calls: [] as string[] };
  const result = (code: number, stdout = '', stderr = '') => ({ code, stdout, stderr, timedOut: false });
  const run: Run = async (_file, args) => {
    const command = args.join(' ');
    world.calls.push(command);
    if (command === 'status --json') return result(0, JSON.stringify({ BackendState: world.backend,
      Self: { DNSName: `${DNS}.` }, CertDomains: [DNS], CurrentTailnet: { MagicDNSEnabled: true } }));
    if (command === 'serve status --json') return result(0, JSON.stringify(world.serve));
    if (command === 'up') { if (initial.upFails) return result(1, '', 'blocked'); world.backend = 'Running'; return result(0); }
    if (command === 'down') { if (initial.downFails) return result(1, '', 'managed'); world.backend = 'Stopped'; return result(0); }
    const on = /^serve --bg --https=(\d+) (http:\/\/127\.0\.0\.1:\d+)$/.exec(command);
    if (on) {
      if (initial.serveFails) return result(1, '', initial.serveFails);
      world.serve = { TCP: { ...world.serve.TCP, [on[1]]: { HTTPS: true } },
        Web: { ...world.serve.Web, [`${DNS}:${on[1]}`]: { Handlers: { '/': { Proxy: on[2] } } } } };
      return result(0);
    }
    const off = /^serve --https=(\d+) off$/.exec(command);
    if (off) {
      if (initial.offFails) return result(1, '', 'failed');
      delete world.serve.TCP?.[off[1]]; delete world.serve.Web?.[`${DNS}:${off[1]}`]; return result(0);
    }
    return result(1, '', `unexpected command ${command}`);
  };
  return { world, run };
}
export const entry = (port = 8787, https = 443) => ({ TCP: { [https]: { HTTPS: true } },
  Web: { [`${DNS}:${https}`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } } } });

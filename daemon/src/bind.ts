export const LOOPBACK = '127.0.0.1';

export function resolveHost(host?: string): string {
  if (host !== undefined && host !== LOOPBACK) {
    throw new Error('Only 127.0.0.1 is supported');
  }
  return LOOPBACK;
}

export function validateOrigin(value: string, dev = false): URL {
  const url = new URL(value);
  if (url.origin !== value || url.username || url.password) {
    throw new Error('Origin must be an exact HTTP(S) origin');
  }
  if (dev) {
    if (!['localhost', '127.0.0.1'].includes(url.hostname) ||
        !['http:', 'https:'].includes(url.protocol)) {
      throw new Error('Loopback development requires a localhost origin');
    }
  } else if (url.protocol !== 'https:' || !url.hostname.endsWith('.ts.net')) {
    throw new Error('Production requires an HTTPS Tailscale MagicDNS origin');
  }
  return url;
}

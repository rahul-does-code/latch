export const MAC_COMMANDS = "latch connect";

export function parsePairingSecret(hash: string, search: string): string | null {
  if (new URLSearchParams(search).has("s")) return null;
  const match = /^#s=([A-Za-z0-9_-]{43})$/.exec(hash);
  return match?.[1] ?? null;
}

declare global {
  interface Window { __latchPair?: string }
}

export function consumePairingSecret(win: Pick<Window, "location" | "history" | "__latchPair">): string | null {
  const { hash, search, pathname } = win.location;
  const handoff = win.__latchPair;
  delete win.__latchPair;
  const secret = parsePairingSecret(handoff ? `#s=${handoff}` : hash, search);
  const params = new URLSearchParams(search);
  const hadQuerySecret = params.has("s");
  params.delete("s");
  if (hash || hadQuerySecret) {
    const query = params.toString();
    win.history.replaceState(null, "", pathname + (query ? `?${query}` : ""));
  }
  return secret;
}

/** Reads a QR code scanned inside the app. Only a code for the address this app came from can pair it. */
export function parsePairingLink(text: string, origin: string): { secret: string } | { error: "not-latch" | "other-mac" } {
  let url: URL;
  try { url = new URL(text); } catch { return { error: "not-latch" }; }
  const secret = url.pathname === "/" && !url.search ? parsePairingSecret(url.hash, url.search) : null;
  if (!secret) return { error: "not-latch" };
  return url.origin === origin ? { secret } : { error: "other-mac" };
}

/** Held in memory only: from the link that opened the page, or from a code scanned in the app. */
export let pairingSecret = typeof window === "undefined" ? null : consumePairingSecret(window);

export function setPairingSecret(secret: string) {
  pairingSecret = secret;
}

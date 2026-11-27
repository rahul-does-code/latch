import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import jsQR from "jsqr";
import { parsePairingLink, setPairingSecret, pairingSecret } from "./pair.ts";

const origin = "https://mac.example.ts.net";
const secret = "Ab1_-".repeat(8) + "xyz";

test("a scanned code pairs only with the address this app was opened from", () => {
  assert.deepEqual(parsePairingLink(`${origin}/#s=${secret}`, origin), { secret });
  assert.deepEqual(parsePairingLink(`https://other.example.ts.net/#s=${secret}`, origin), { error: "other-mac" });
  for (const text of ["hello", "", origin, `${origin}/#s=short`, `${origin}/x#s=${secret}`,
    `${origin}/?s=${secret}`, `${origin}/?q=1#s=${secret}`, "https://example.com/"]) {
    assert.deepEqual(parsePairingLink(text, origin), { error: "not-latch" }, text);
  }
});

test("a scanned secret replaces the one the page was opened with", () => {
  setPairingSecret(secret);
  assert.equal(pairingSecret, secret);
});

// The QR exactly as the Mac draws it in Terminal: half-block characters, light text on a dark background.
for (const inverted of [false, true]) {
  test(`the in-app decoder reads the Terminal QR (${inverted ? "light" : "dark"} theme)`, () => {
    const qr = createRequire(new URL("../../daemon/package.json", import.meta.url))("qrcode-terminal");
    const link = `${origin}/#s=${secret}`;
    let image = "";
    qr.generate(link, { small: true }, (value: string) => { image = value; });
    const halves: Record<string, [number, number]> = { "█": [1, 1], "▀": [1, 0], "▄": [0, 1], " ": [0, 0] };
    const rows = image.replace(/\n$/, "").split("\n").flatMap(line => {
      const cells = [...line].map(char => halves[char]!);
      return [cells.map(cell => cell[0]), cells.map(cell => cell[1])];
    });
    const scale = 6, pad = 4 * scale;
    const width = rows[0]!.length * scale + pad * 2, height = rows.length * scale + pad * 2;
    const background = inverted ? 255 : 0;
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const lit = rows[Math.floor((y - pad) / scale)]?.[Math.floor((x - pad) / scale)] ?? 0;
      pixels.set([lit ? 255 - background : background, lit ? 255 - background : background, lit ? 255 - background : background, 255], (y * width + x) * 4);
    }
    assert.equal(jsQR(pixels, width, height)?.data, link);
  });
}

import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/** pdf.js loads these by name while it draws, so they are copied beside the app unhashed. */
function pdfAssets(): Plugin {
  return {
    name: "latch-pdf-assets",
    apply: "build",
    generateBundle() {
      const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
      for (const folder of ["cmaps", "standard_fonts", "wasm"]) {
        for (const name of readdirSync(join(root, folder))) {
          // Only the plain JavaScript image decoders: the page's security policy forbids WebAssembly.
          if (folder === "wasm" && !/^(jbig2|openjpeg)_nowasm_fallback\.js$|^LICENSE/.test(name)) continue;
          this.emitFile({ type: "asset", fileName: `pdfjs/${folder}/${name}`, source: readFileSync(join(root, folder, name)) });
        }
      }
    },
  };
}

export default defineConfig({
  resolve: { tsconfigPaths: true },
  plugins: [tailwindcss(), react(), pdfAssets()],
  // The terminal emulator dominates the bundle, and the app is served from the user's own Mac.
  build: { chunkSizeWarningLimit: 700 },
});

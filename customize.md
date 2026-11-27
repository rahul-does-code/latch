# Customizing Latch's colors

Latch has no color setting. To change its colors, edit the source and install your own build. Everything here affects only the phone app.

All paths are relative to the repository folder. Run `npm install && npm install --prefix daemon` once before previewing or checking changes.

## 1. App colors

Most of the app takes its colors from seven values in the `@theme` block at the top of [`src/styles.css`](src/styles.css). Change a value and every use of it follows.

| Name | Default | Used for |
| --- | --- | --- |
| `--color-ink` | `#100e0c` | Page background, text on accent-colored buttons, the dimmed layer behind panels |
| `--color-panel` | `#1c1915` | Panels and the keys under the terminal |
| `--color-panel-2` | `#26221c` | Raised buttons in the demo screen |
| `--color-line` | `#3a342c` | Borders and dividers |
| `--color-paper` | `#f3ecdf` | Main text, and the backing behind PDF pages |
| `--color-mist` | `#b8aea0` | Secondary text |
| `--color-amber` | `#e5bd72` | Accent: icons, highlighted buttons, focus outlines, text selection |

Keep the names and change only the values. The components refer to them by name (`bg-ink`, `text-amber` and so on), so renaming `amber` means editing every component that uses it.

## 2. Terminal colors

The terminal does not read the values above. Its colors are set where it is created, in [`src/components/latch/real-terminal-screen.tsx`](src/components/latch/real-terminal-screen.tsx):

```ts
theme: { background: "#100e0c", foreground: "#eee9df", cursor: "#e4ac60" } });
```

Set `background` to the same value as `--color-ink`, or the terminal shows as a box of a different color.

To change the colors that programs use in their output (`ls`, `git diff`, your prompt), add any of these keys to the same `theme` object:

```ts
black, red, green, yellow, blue, magenta, cyan, white,
brightBlack, brightRed, brightGreen, brightYellow,
brightBlue, brightMagenta, brightCyan, brightWhite,
selectionBackground
```

Keys you leave out keep the defaults of [xterm.js](https://xtermjs.org/docs/api/terminal/interfaces/itheme/).

## 3. Other places that repeat the background

Change these together with `--color-ink`:

| File | What to change | Where you see it |
| --- | --- | --- |
| `src/components/latch/real-terminal-screen.tsx` | `background: "#100e0c"` on the last `<div ref={cover}>` | The blank cover that hides the terminal when you leave the app |
| `src/lib/pair-transport.test.ts` | The same hex value in the `assert.match` that checks the cover | A test; it fails if it does not match the cover |
| `index.html` | `<meta name="theme-color" content="#0d0d0b" />` | The browser's toolbar color |
| `public/manifest.webmanifest` | `background_color` and `theme_color` | The Home Screen app's launch screen and bars |

The last two ship as `#0d0d0b`, slightly darker than `--color-ink`.

## 4. Logo and icons (optional)

The logo has its own three colors: `#0d0d0b` (background), `#e8b44a` (bar) and `#f3ece0` (block). They appear in:

- `src/components/latch/logo.tsx`, the logo inside the app
- `public/logo.svg` and `public/favicon.svg`

These images are not generated from the SVG files, so export new ones at the same pixel sizes:

- `public/icons/icon-192.png`
- `public/icons/icon-512.png`
- `public/icons/icon-maskable.png`
- `public/icons/apple-touch-icon.png`
- `public/og.png`, the preview image for shared links

## Example: a blue dark theme

In `src/styles.css`:

```css
  --color-ink: #0d1117;
  --color-panel: #161b22;
  --color-panel-2: #21262d;
  --color-line: #30363d;
  --color-paper: #e6edf3;
  --color-mist: #9da7b3;
  --color-amber: #79b8ff;
```

In `src/components/latch/real-terminal-screen.tsx`, the terminal theme:

```ts
theme: { background: "#0d1117", foreground: "#e6edf3", cursor: "#79b8ff" } });
```

Then replace the old background with `#0d1117` in the four places in [section 3](#3-other-places-that-repeat-the-background).

## Keeping it readable

Check these pairs with a contrast checker. Aim for at least 4.5:1.

- `paper` and `mist` on `ink` and on `panel`
- `amber` on `ink` and on `panel`
- `ink` on `amber` (highlighted buttons)
- The terminal's `foreground` on its `background`

For a light theme, `ink` becomes the light color and `paper` the dark one. The accent usually needs to be darker, and you should set the terminal colors in section 2 too, because several of the defaults, such as yellow and white, are hard to read on a light background.

## Preview

```sh
npm run dev
```

Open <http://127.0.0.1:8080/?demo=1>. This shows the app with a fake shell, which is enough to check the app colors. The demo does not use the real terminal, so check the terminal colors after installing.

## Install your version

```sh
./scripts/check.sh      # lint, typecheck, tests, builds
latch stop --drop       # ends the current connection
./install.sh
latch connect
```

Reload the page on your phone, or close and reopen the Home Screen app. Paired phones stay paired. If the Home Screen icon or launch colors do not change, remove Latch from the Home Screen and add it again.

## Keeping your colors after an update

Updating pulls new code, which can conflict with your edits. Keep them committed on your own branch:

```sh
git switch -c my-colors
git commit -am "My colors"
```

To update:

```sh
git switch main && git pull
git switch my-colors && git merge main
latch stop --drop && ./install.sh
```

If you replaced images, they are already tracked by Git, so `git commit -a` includes them.

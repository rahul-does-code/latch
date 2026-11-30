# Changelog

## 0.2.0 (2026-11-29)

- `latch connect`: one command that turns on Tailscale if needed, publishes Latch to your tailnet, and shows the pairing code.
- Stop from the Mac or the phone: keep the Mac awake, or drop the connection and undo what Latch changed.
- `latch open <file>`: open an image, PDF or text file from your Mac on your phone, through a one-time link. `latch shell-hook` makes `open <file>` do the same inside Latch shells.
- `latch settings`: how long a file link lasts (2 minutes by default, up to unlimited) and how much Latch notifies.
- Copy and paste buttons on the phone terminal.
- Press and hold to select text in the phone terminal, and swipe to scroll it.
- Far fewer Mac notifications by default.
- Optional closed-lid mode that restores normal sleep afterwards.
- Scan the pairing QR inside the app, so an iPhone home screen app can be paired.
- A menu in the `latch connect` window: `p` shows a pairing QR there, `s` asks how to stop.
- The pairing code is now six digits, shown as `123-456`.
- `latch status`, `latch stop`, `latch doctor`, `latch help`.
- One-step installer, `./install.sh`.
- Fixed: the Home Screen app could scroll and blur its header under the status bar. It is now one fixed page.
- Fixed: tmux import always failed; pairing was refused when tmux had no server; repeated terminal resizing showed "Too many requests"; `localhost` development origins returned an error.
- Security: updated PDF.js to 6.5 for advisory GHSA-hq66-cqwq-w95j.
- Much smaller install: about 7 MB. The installer removes unused terminal library files and its own build downloads.
- Requires Node.js 22 or newer.

## 0.1.0

- Added a macOS daemon and phone browser terminal over Tailscale Serve.
- Added QR and code pairing, device listing and revocation.
- Added multiple session tabs, login shells, and tmux session import.
- Added an optional LaunchAgent and a local demo mode.
- Documented setup, the threat model, and known security limitations.

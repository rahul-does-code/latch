# Release checklist

What must be done by a person before Latch is public. Nothing here has been done unless ticked.

## Test on real hardware

- [ ] iPhone (and ideally Android) over Tailscale, on Wi-Fi and mobile data: pair, type, switch apps, reconnect, tmux import.
- [ ] Phone Disconnect: keep awake, then reconnect after 30 minutes. Drop, with Tailscale off beforehand and on beforehand.
- [ ] `latch open` on iPhone: a photo, a multi-page PDF, a long text file, an HTML file. `open` from a Latch tab, and `latch open` from tmux and from the Mac.
- [ ] Close the Terminal window after keep awake; run `latch status` and `latch stop --drop`.
- [ ] Closed-lid mode: password prompt, lid shut on battery and on power, disconnect, confirm `pmset -g` shows sleep restored. On a Mac where `SleepDisabled` is already 1, restore it first or Latch will change nothing.
- [ ] Closed-lid mode after `kill -9` of Latch, and after a restart.
- [ ] A clean second Mac (and an Intel Mac if you support it): `./install.sh`, `latch doctor`, `latch connect`.
- [ ] The checklist in `docs/THREAT-MODEL.md`, section 7.

## Review

- [ ] Independent human security review, or keep the unaudited warning prominent.
- [x] Secrets scan of the full history, for example `gitleaks git .`.
- [x] Commit history shows personal email addresses. Decide whether that is acceptable before publishing.

## Turn on automation

- [x] Confirm the CI workflow passes on `main`.

## Publish

- [x] Make the repository public.
- [x] Settings → Security: enable private vulnerability reporting.
- [x] Set the description and topics (terminal, macos, tailscale, tmux, pwa).
- [ ] Date the 0.2.0 entry in `CHANGELOG.md`, tag `v0.2.0`, create the release.
- [ ] Optional npm release: confirm `latch-terminal` is still free, remove `"private": true` from `daemon/package.json`, build both parts, review `npm pack --dry-run`, publish from `daemon/`, then update the README install steps.
- [ ] Install from the public instructions on a Mac that has never seen the project.

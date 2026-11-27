<p align="center">
  <img src="public/logo.svg" width="120" alt="Latch logo: an amber bar beside a cream bar on a dark rounded square.">
</p>

# Latch

A terminal for your Mac, on your phone, over Tailscale.

**Tiny: under 10 MB on disk.** About 7 MB for the app and 2 MB for the cloned repo, and it idles at around 31 MB of memory.[^size]

[^size]: Measured from a fresh install on an Apple silicon Mac with Node.js 26. Memory is the macOS physical footprint with no phone connected and no shell open; `ps` reports a higher resident size, around 55 to 70 MB. Not counted: Node.js, Git, Tailscale, npm's download cache, and the shells you run. Building it temporarily takes a few hundred MB, which the installer deletes from the cloned folder.

```sh
latch connect
```

Scan the QR code with your phone, type the 6-digit code, and you have a shell on your Mac. No SSH keys, no port forwarding, no separate phone app.

> **Experimental and unaudited.** Latch has had no independent human security audit and no penetration test. **A paired phone is you, logged in to your Mac.** Read [Security](#security) before you pair one.

## Let your AI install it

Just want to use Latch? Paste this into Claude Code or another AI coding tool that can run commands on your Mac:

```text
Install Latch from https://github.com/rahul-does-code/latch on this Mac and do the heavy lifting for me.

1. Clone it, but run nothing from it yet.
2. Audit it for security: read install.sh, the package.json files and their install scripts,
   SECURITY.md, docs/THREAT-MODEL.md and the code in daemon/src and src. Run npm audit.
   Tell me what you found, including anything you could not check, and wait for my go-ahead.
3. Run ./install.sh without sudo, then latch doctor, and help me fix whatever it reports.
4. Ask me before changing anything else on my Mac or in Tailscale.
5. Finish with a short summary: the steps I do myself to pair my phone, the everyday
   commands, how to stop and uninstall, and the main risks.

I will run latch connect myself in a normal Terminal window. Do not run it for me.
```

You still do a few things yourself: install [Tailscale](https://tailscale.com/download) on your Mac and phone, sign in to the same account, then run `latch connect` and scan the QR code. An AI audit is a useful check, but it is not an independent security audit.

## Contents

- [Let your AI install it](#let-your-ai-install-it)
- [What you need](#what-you-need)
- [Install](#install)
- [Connect your phone](#connect-your-phone)
- [Using the terminal](#using-the-terminal)
- [Showing files on your phone](#showing-files-on-your-phone)
- [Stopping: keep awake or disconnect](#stopping-keep-awake-or-disconnect)
- [Changing the colors](#changing-the-colors)
- [Commands](#commands)
- [What Latch changes on your Mac](#what-latch-changes-on-your-mac)
- [Troubleshooting](#troubleshooting)
- [Update and uninstall](#update-and-uninstall)
- [Security](#security)
- [Limitations](#limitations)
- [FAQ](#faq)
- [Alternatives](#alternatives)
- [Development](#development)

## What you need

| | |
| --- | --- |
| **A Mac** | macOS, with [Node.js](https://nodejs.org) 22 or newer and Git |
| **A phone** | A current mobile browser |
| **Tailscale** | [Installed](https://tailscale.com/download) on both, signed in to the **same account** |
| **Two tailnet settings** | **MagicDNS** and **HTTPS Certificates**, both on the [DNS page](https://login.tailscale.com/admin/dns) of the Tailscale admin console |

Tailscale is a private network between your own devices. Latch uses it so your Mac is never exposed to the public internet. Turning on HTTPS Certificates records your Mac's Tailscale name in public certificate logs; the name becomes visible, the Mac does not become reachable.

tmux is optional. You only need it to open tmux sessions you already have.

## Install

```sh
git clone https://github.com/rahul-does-code/latch.git
cd latch
./install.sh
```

The installer builds Latch, installs the `latch` command for your user, and finishes by running `latch doctor`, which checks your setup and tells you how to fix anything that is wrong. Do not use `sudo`.

After installing, the app and the cloned folder together take under 10 MB. The installer downloads a few hundred MB to build it, then deletes those downloads from the cloned folder (npm may keep its own download cache). Node.js, Git and Tailscale are extra.

**If it says npm cannot install without administrator rights**, install into your home folder:

```sh
LATCH_PREFIX="$HOME/.local" ./install.sh
```

**If your shell cannot find `latch` afterwards**, run the `export PATH=...` line the installer prints, then open a new Terminal window.

## Connect your phone

1. On the Mac, open **Terminal** (a normal window, not inside tmux or screen) and run:

   ```sh
   latch connect
   ```

   Latch turns Tailscale on if it is off, publishes itself to your tailnet only, and shows a QR code with a 6-digit code under it, like `123-456`. If the window is too small for the QR code, enlarge it and press `p`.

2. On the phone, make sure Tailscale is connected. Open the **camera**, point it at the QR code, and tap the link.

3. Type the 6-digit code. The code works once, for two minutes. Five wrong tries cancel it.

4. Tap **New shell**.

Leave the Terminal window open while you use Latch. Next time, run `latch connect` again and open the same address on your phone; a paired phone does not need a new code. To pair another phone, press `p` in that window:

```text
Latch menu
  p  Pair a phone
  s  Stop (or press Ctrl-C)
```

The QR code appears in the same window. Press any key to hide it; it also disappears once used or after two minutes. `latch pair` from another window shows it there too.

**Home screen (optional).** Add the page to your home screen from your browser's share menu. On iPhone, the home screen app does not share Safari's pairing, so pair it once on its own: press `p` in the Latch window on the Mac, open Latch from the home screen, tap **Scan the QR**, then **Open camera**, allow the camera, and type the code. Do not use the Camera app for this; its link opens in the browser.

## Using the terminal

- **Tabs.** Up to eight sessions. `+` opens a new shell or imports a tmux session. The `⋯` button next to a tab renames or closes it.
- **Scrolling.** Swipe the terminal to see earlier output.
- **Copy and paste.** Press and hold text in the terminal to select it, drag to extend, then tap **Copy**. The `copy` key opens the tab's text, where you can select part or copy everything. `paste` sends your phone's clipboard to the terminal; iPhone asks you to confirm with a **Paste** bubble.
- **Key row.** `ctrl` (applies to the next key), `esc`, `tab`, arrows, `|`, `~`, `/`.
- **Type size.** Tap **Mac session** at the top left.
- **Reconnecting.** If your phone loses signal or you switch apps, Latch reconnects by itself. Your shells keep running on the Mac, and recent output is replayed.
- **tmux.** Create sessions in your own terminal (`tmux new -s work`), then choose **Import tmux session**. You type into the live session, including any password prompt it is showing. Closing the tab leaves tmux running.

While a phone has a terminal open, Latch keeps the Mac from idle sleeping.

## Showing files on your phone

In any Latch tab, or in any Terminal window on the Mac:

```sh
latch open ~/Documents/report.pdf
```

Your Mac shows a notification and the file opens on your phone. The phone that last typed in that tab gets it. From a tmux tab or a window on the Mac, the phone you used last gets it.

| | |
| --- | --- |
| **Opens** | Images (PNG, JPEG, GIF, WebP, HEIC and AVIF where your browser supports them), PDFs, and text files. HTML and SVG show as plain text |
| **Limits** | 25 MB, regular files inside your home folder (links are followed first). The first 1 MB of a long text file is shown |
| **Link** | Works once, only for that phone, for 2 minutes unless you change it. To see the file again, run the command again |
| **Missed it?** | If the phone was in another app or offline, the newest file opens when it reconnects, as long as its link is still good |

**How long a link lasts** is a setting. The phone downloads a file as soon as it arrives, so the time only matters when the phone misses it. 2 minutes is recommended: it keeps the window for an unused link short.

```sh
latch settings                       # show settings
latch settings link-time 30          # minutes, up to 10080 (a week)
latch settings link-time unlimited   # until used or Latch stops
```

**Make `open` do it too (optional, zsh).** Add this line to `~/.zshrc`, then open a new Latch tab:

```sh
[[ -n $LATCH_SESSION ]] && eval "$(latch shell-hook)"
```

Inside a Latch tab, `open file` then shows that file on your phone. Anything else (`open .`, `open -a Preview file`, links, several files) works as usual, and so does `open` everywhere outside Latch. In tmux tabs `open` is left alone: use `latch open`.

Only a program running as you on the Mac can send a file. Text printed in a terminal cannot. If macOS asks whether your terminal may access a folder such as Downloads, allow it, or Latch cannot read files there.

## Stopping: keep awake or disconnect

You can stop from either side.

- **On the Mac:** press `Ctrl-C` in the Latch window, or run `latch stop` in any window.
- **On the phone:** tap **Disconnect** at the top right.

| | Keep Mac awake | Drop the connection |
| --- | --- | --- |
| Shells | Keep running | Ended (tmux sessions survive) |
| Latch | Keeps running | Quits |
| Tailscale Serve entry | Stays | Removed |
| Tailscale | Stays on | Turned off **only if Latch turned it on** |
| Mac sleep | Held awake | Back to normal |
| Reconnect from your phone | Yes | Not until you run `latch connect` on the Mac |

On the Mac the menu looks like this:

```text
How do you want to stop?
  k  Keep this Mac awake, so you can reconnect later (leave the lid open)
  l  Keep awake with the lid closed (uses more battery)
  d  Disconnect: quit Latch, end its shells, unpublish it, and turn Tailscale off
  c  Cancel
```

Pressing `Ctrl-C` a second time disconnects.

**After choosing keep awake** you can close the Terminal window; Latch carries on in the background. A closed window cannot show a QR code, so pairing a *new* phone then needs a restart (`latch connect`, then `p`). To end it, run `latch stop --drop`.

**Closing the window without choosing keep awake disconnects.**

### Closed lid

Keep awake normally needs the **lid open**: closing a MacBook puts it to sleep. If you need it shut, choose `l`, or run `latch connect --lid-closed`, or `latch stop --keep --lid-closed`.

> **Drawbacks.** Your battery drains faster. The Mac can get hot: never leave it in a bag or on soft bedding. Keep it plugged in if you can.

- Latch asks for your Mac password once, to turn off system sleep (`pmset disablesleep`).
- Sleep is restored when you disconnect, if Latch quits or crashes, and when the battery reaches 15%.
- If the Mac loses power or restarts while this is on, the setting may remain. `latch doctor` detects it, and `sudo pmset -a disablesleep 0` fixes it.
- If sleep was already disabled before Latch, Latch leaves it exactly as it is.
- This can only be turned on at the Mac, never from the phone.

## Changing the colors

Latch has no color setting, but you can edit the source and install your own build. See [customize.md](customize.md).

## Commands

| Command | What it does |
| --- | --- |
| `latch connect` | Start Latch and its menu (`p` pair, `s` stop). Shows a QR code if no phone is paired. If Latch is already running, shows its status and options |
| `latch connect --pair` | Start and show a new QR code |
| `latch connect --lid-closed` | Start, keep awake, and allow the lid to be closed |
| `latch connect --port 8788` | Use another local port |
| `latch connect --https-port 8443` | Use another Tailscale HTTPS port. This changes the address, so phones must pair again |
| `latch stop` | Ask how to stop |
| `latch stop --keep` | Keep awake. Add `--lid-closed` to allow a closed lid |
| `latch stop --drop` | Disconnect. Also cleans up after a crash |
| `latch status` | Show whether Latch is running |
| `latch open <file>` | Show an image, PDF or text file on your phone |
| `latch settings` | See or change the file link time and notifications |
| `latch shell-hook` | Print the zsh setup that makes `open <file>` do that |
| `latch doctor` | Check your setup and explain fixes (`--json` for scripts) |
| `latch pair` | Show a QR code to pair another phone |
| `latch devices` | List paired phones |
| `latch revoke <id>` | Remove one phone |
| `latch revoke --all` | Remove every phone |
| `latch --version`, `latch help` | Version and help |

`latch start`, `latch up`, `latch install-agent` and `latch uninstall-agent` are for running Latch with a Serve setup you manage yourself. See [docs/SETUP.md](docs/SETUP.md).

## What Latch changes on your Mac

| Change | When | Undone by |
| --- | --- | --- |
| Creates `~/.latch` (paired phones and a small state file) | First run | Delete the folder |
| Runs `tailscale up` | Only if Tailscale was off | Drop the connection |
| Adds a Tailscale Serve entry on port 443 pointing at Latch | `latch connect` | Drop the connection |
| Runs `caffeinate` | While a terminal is open, or in keep awake | Closing, or drop |
| Turns off system sleep | Only in closed-lid mode, with your password | Drop, quit, or low battery |

Latch never turns on Tailscale Funnel, never resets your Serve configuration, and never replaces an entry it did not make. If something else uses port 443, it stops and tells you. An entry that already points exactly at Latch is treated as Latch's, and removed on disconnect.

If Latch is killed or the Mac crashes, the Serve entry can remain. Run `latch stop` to clean up.

## Troubleshooting

Start with `latch doctor`.

| What you see | What to do |
| --- | --- |
| `Tailscale is not installed` | Install it from [tailscale.com/download](https://tailscale.com/download) |
| `Tailscale is not signed in` | Open the Tailscale app and sign in |
| `no Tailscale MagicDNS name` | Turn on MagicDNS on the [DNS page](https://login.tailscale.com/admin/dns) |
| `HTTPS Serve is not enabled` | Open the link Latch prints, or enable HTTPS Certificates on the DNS page |
| `Tailscale refused to change Serve` | Run `sudo tailscale set --operator=$USER` once |
| `Serve port 443 is already in use` | Run `latch connect --https-port 8443` |
| `Port 8787 is already in use` | Run `latch connect --port 8788` |
| `Funnel is on` | Run `tailscale funnel reset`. Latch will not run while your Mac is public |
| `cannot show a pairing code in this window` | Use a normal Terminal window, outside tmux and screen |
| `Terminal too small for the QR code` | Enlarge the window and press `p` |
| `Latch cannot start a shell` | Run `./install.sh` again |
| Phone cannot open the page | Check Tailscale is on in the phone, the Mac is awake, and `latch status` says running |
| `Pairing failed` | The code expired or was mistyped. Press `p` in the Latch window and scan the new QR code |
| Phone says not paired or revoked | Tap **Mac session**, then **Forget this Mac**, and pair again |
| Phone stuck on **Reconnecting** | The Mac is asleep, offline, or Latch stopped. Check the Mac |
| Too many or too few notifications | `latch settings notifications quiet`, `all` or `off` |
| Notifications do not appear | Allow notifications for Script Editor in System Settings. With a closed Latch window, Latch refuses phone actions it cannot announce |

## Update and uninstall

Update:

```sh
latch stop --drop
cd latch && git pull && ./install.sh
```

Uninstall:

```sh
latch stop --drop
latch uninstall-agent        # only if you installed the startup agent
npm uninstall -g latch-terminal
rm -rf ~/.latch
```

If you installed with `LATCH_PREFIX`, use `npm uninstall -g --prefix "$HOME/.local" latch-terminal`.

## Security

**A paired phone can do anything you can do in a terminal on that Mac:** read and change your files, use your SSH keys and unlocked keychain, and install software that outlives Latch. Pair only phones you control, and protect them with a passcode.

How access is limited:

- Latch listens only on your Mac itself (`127.0.0.1`). Tailscale Serve carries it to your own devices over HTTPS.
- Pairing needs both a one-time QR link and a 6-digit code shown on your Mac's screen.
- Your Mac shows a notification when a phone pairs, when it connects after 30 minutes away, when a file is sent to it, and when it asks to keep awake or disconnect. `latch settings notifications all` announces every action; `off` announces pairing only.
- Pairing tokens **do not expire**. Remove phones you no longer use.

**Lost phone?** Run `latch revoke --all`, then remove the phone from your Tailscale admin console. If it may have been used after you lost it, treat your Mac account as compromised: check `~/Library/LaunchAgents`, `~/.ssh/authorized_keys` and your shell startup files. Erasing the phone does not revoke it, and revoking cannot undo commands already run.

**Unpair this phone** (under **Mac session**) removes the phone's access on the Mac. **Forget this Mac** only clears the phone; the Mac still trusts it.

Details: [SECURITY.md](SECURITY.md) and [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md). Reviews so far have been AI-assisted only.

## Limitations

- macOS only. One Mac per address.
- The Mac must be on, awake, and online.
- A paired phone has your full account. There is no command filter and no read-only mode.
- tmux is the only way to open an existing terminal session. Latch cannot attach to Terminal.app, iTerm2 or other windows ([research notes](docs/TERMINAL-ADAPTERS.md)).
- File transfer goes one way and is for viewing: `latch open` sends one image, PDF or text file (up to 25 MB) to your phone. There is no upload, no file browser, and no download button.
- Shells and scrollback live in memory and end when Latch quits.
- Latch does not start at login unless you set up the advanced startup agent.

## FAQ

**Do my phone and Mac need the same Wi-Fi?** No. They only need to be on the same tailnet. Mobile data works.

**Is anything sent to a Latch server?** There is no Latch server. Traffic goes between your devices through Tailscale.

**Why did disconnect leave Tailscale on?** It was already on before `latch connect`, so something else may depend on it.

**Why did disconnect turn Tailscale off?** `latch connect` turned it on. Other things that started using it in the meantime lose it too.

**Can two phones connect at once?** Yes. They share the same sessions.

**Can I use it without Tailscale?** No. Do not put Latch behind a public tunnel.

## Alternatives

Latch is young and unaudited. These may suit you better.

- **SSH apps** such as [Termius](https://termius.com) and [Blink](https://blink.sh) (iPhone and iPad): mature terminal clients that connect to any SSH host.
- **[Tailscale SSH](https://tailscale.com/kb/1193/tailscale-ssh):** SSH managed by your tailnet, used with an SSH client. On a Mac, serving it requires the open source `tailscaled` rather than the Tailscale app.
- **[ttyd](https://github.com/tsl0922/ttyd) and [WeTTY](https://github.com/butlerx/wetty):** general-purpose terminals in a browser that you configure and secure yourself.
- **[mosh](https://mosh.org):** a remote shell built for unreliable connections, with its own client.

Latch is narrower than all of them: one Mac, a phone browser, pairing by QR code, and a single command to set up and tear down.

## Development

![Latch architecture: a phone browser connects through Tailscale Serve to the Mac daemon, which starts shells or attaches to tmux; pairing uses a QR code, and the CLI uses a local control socket.](docs/architecture.svg)

| Path | Contents |
| --- | --- |
| `daemon/` | The Mac program: command line, server, tests |
| `src/` | The phone app (React, xterm.js) |
| `docs/` | Setup, specification, threat model, release checklist |

```sh
npm install && npm install --prefix daemon
./scripts/check.sh            # lint, typecheck, tests, builds
./scripts/smoke-package.sh    # install into a temporary folder and try it
LATCH_KEEP_DEPS=1 ./install.sh  # install, but keep the downloaded dependencies
npm run dev                   # phone app only; add ?demo=1 for a fake shell
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE).

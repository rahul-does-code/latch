# Advanced setup

**Most people do not need this page.** Install with `./install.sh` and run `latch connect`; the [README](../README.md) covers that.

This page is for running Latch with a Tailscale Serve setup you manage yourself (`latch up`), for the startup agent, and for details on devices and tmux. `latch up` and `latch start` only read Tailscale's status. They never change it, and a phone cannot stop them.

![Latch architecture: phone browser connects through Tailscale Serve to the Mac daemon, with pairing and local control paths.](architecture.svg)

## 1. Prerequisites

The same as the README: macOS, Node.js 22 or newer, Tailscale signed in on both devices, MagicDNS and HTTPS Certificates enabled. Run Latch as your own user; it refuses to run as root.

## 2. Install

```sh
git clone https://github.com/rahul-does-code/latch.git
cd latch
./install.sh
```

## 3. Publish loopback with Tailscale Serve

The phone origin is `https://<your-node>.<your-tailnet>.ts.net` on port 443. The daemon listens on `127.0.0.1:8787`. You publish it. Latch does not run this command:

```sh
tailscale serve --bg --https=443 http://127.0.0.1:8787
```

A custom `--port` must be from 1024 through 65535, and the loopback port in the URL above must match it. Keep HTTPS on 443. Never pass `funnel`.

## 4. Start

Use a normal terminal tab, such as Terminal.app, with no tmux and no screen. Do not start Latch inside a shell that Latch is already serving.

```sh
latch up --origin https://<your-node>.<your-tailnet>.ts.net --pair
```

`--origin` is required, or set `LATCH_ORIGIN` to the same value. It must be exactly that origin: `https`, no path, no trailing slash.

`latch up` binds `127.0.0.1` and reads Tailscale with `tailscale status --json` and `tailscale serve status --json`. It does not change Serve. A matching proxy allows phone connections.

If Serve is readable, Funnel is absent from the serve JSON (`Funnel: true` anywhere, or an `AllowFunnel` that is not a map of only `false` values), and the proxy is not this port, Latch prints the command from section 3 and still listens only on loopback, with the phone path closed. If status cannot be read, or Funnel is present in that serve JSON, Latch logs `Warning: Tailscale Serve is unsafe; phone connections closed.` The check repeats every 30 seconds. Sockets stay open until a check fails. That failing check closes phone sockets and wipes scrollback. A later healthy check opens the phone path.

`--pair` draws the QR and code on this terminal when the phone path is up and the terminal is accepted. A missing `~/.latch/devices.json` is created empty and does not by itself open pairing. An existing empty device file does.

`latch up` rejects `--allow-loopback` and `--host`. Those flags exist on `latch start` for localhost development and are not a phone setup. `latch start` also checks Serve unless `--allow-loopback` is set.

Leave this process running. Ctrl-C sends SIGINT. SIGINT and SIGTERM remove `~/.latch/control.sock`.

## 5. Pair

The QR and the line `Pairing code:` are drawn on the terminal that started the daemon, on the alternate screen. The window lasts two minutes. Five failed attempts burn it. One success burns it too. A pairing that passes the secret and code but then fails the notification still burns the window; run `latch pair` again (under `latch connect`, press `p`).

On the phone, open the QR with the phone camera so the browser loads `https://<your-node>.<your-tailnet>.ts.net/#s=...`. The page drops the fragment, then asks for the six digits.

An iPhone home screen app has its own storage and the Camera app cannot open links in it, so it can scan the QR itself: **Scan the QR**, then **Open camera**. It accepts only a pairing link for the address the app was loaded from. Frames are decoded on the phone and are never stored or sent. The code screen fails unless the secret came from one of these two paths.

To open another window while the daemon is up, from a plain terminal (not tmux, not screen, not a Latch shell):

```sh
latch pair
```

That process does not print the secret. The daemon draws on the startup terminal and the command prints `Pairing window opened. Look at the daemon's terminal.`

Anyone who can see the QR and the code, and can reach the Serve port, can enroll a shell that lasts until you revoke it.

Notifications use the line `Latch <event>: <id> (device <deviceId>) from <peer>`. Pair, the first `hello` on a socket (`attach`), create, import, close, a tmux rename, and the first session-attach for that device, session, notice text, and peer wait for delivery. If that delivery fails, the action is refused. Unpair does not wait. A native-shell rename does not wait. Repeat session-attach with the same key within 60 seconds skips the notifier and still attaches. Every new socket still notifies `attach` on hello. Banners are also limited to one osascript per device per 2 seconds, with a `+N more` suffix on the next banner that is actually sent; the 60-second skip never increments that counter. The startup terminal prints the same line when the daemon captured one. When that TTY exists, a successful TTY write is enough even if the banner fails. With no TTY (LaunchAgent), the banner is required. Focus and Do Not Disturb can hide a banner that the notifier still counts as delivered. Read the terminal line. Under Serve the peer is the loopback proxy, often `127.0.0.1`, not the phone.

Adding the page to the home screen is up to the browser. The manifest asks for standalone display. The home screen app is a separate device in `latch devices` from the browser. There is no service worker.

## 6. Sessions

The tab bar lists sessions. `+`, then New shell, starts a login shell. The limit is eight. Each tab has Rename and Close. Close asks you to confirm. Closing a shell tab ends that shell. Closing a tmux tab detaches Latch and leaves the tmux session running.

The key row sends Esc, Ctrl (sticky for the next key), Tab, arrows, `|`, `~`, and `/` to the active tab. The Mac session sheet sets type size and holds **Unpair this phone** and **Forget this Mac**.

**Unpair this phone** revokes this phone’s token on the Mac, then forgets it here. **Forget this Mac** deletes `latch-device` and clears the phone's terminals. Forget does not revoke. The token on the Mac stays valid until you unpair or run `latch revoke`. While a phone is subscribed to a session, the daemon holds `caffeinate -i`.

`?demo=1` is a fake shell in the page. It never opens a socket.

## 7. tmux

On the Mac, create sessions in your own terminal. Names are one letter, digit, or `_`, then up to 63 more of those or `-`. On the phone, choose Import tmux session. Latch lists names and attaches without detaching your other clients. If tmux is missing, the phone says tmux is unavailable.

Import types into that live session. Other clients see the same pane, including a password prompt.

## 8. Devices, revoke, lost phone

```sh
latch devices
latch revoke <id>
latch revoke --all
```

`devices` prints one JSON object per line with `id`, `label`, `created`, and `lastSeen`, and omits the token hash. `revoke` takes that `id`, or `--all`.

If the control socket answers, revoke closes matching sockets before returning. If it does not (`ENOENT` or `ECONNREFUSED`), the CLI writes `~/.latch/devices.json` and prints `Control socket unreachable; devices removed from disk. A running daemon drops them within a few seconds; if one is running, check latch devices after.` The daemon rereads that file every 2 seconds and drops sockets of ids that are gone, including when `control.sock` was unlinked. An unreadable store drops every authenticated socket. `pair` needs a running daemon. `devices` with no socket lists from disk and says so.

A paired shell is the same user. It can read and replace `~/.latch`. Revoke cannot contain that.

From the phone, **Unpair this phone** revokes that device on the Mac. Forget alone does not.

If the phone is lost:

1. `latch revoke --all` on the Mac.
2. Remove the phone from the tailnet.
3. If it may have connected after the loss, treat the Mac account as compromised. Inspect `~/Library/LaunchAgents`, `~/.ssh/authorized_keys`, and shell startup files.
4. Erasing the phone does not revoke. Forget on the phone does not revoke. Revoke does not undo a command that already ran. `revoke --all` leaves current shells and tmux clients running and wipes scrollback. A phone you pair next gets an empty screen until the shell prints again.

## 9. LaunchAgent (optional)

The agent starts Latch at login as your user. Nothing installs it for you. It runs `start` with the origin and port you give. It has no terminal, so it cannot pair. Notifications then depend on the macOS banner alone.

In a real terminal:

```sh
latch install-agent --origin https://<your-node>.<your-tailnet>.ts.net --port 8787
```

It prints the plist and reads `Install this LaunchAgent? [y/N]` from `/dev/tty`. The file is `~/Library/LaunchAgents/com.latch.daemon.plist`. To pair, stop the agent and run `latch up --pair` in a plain terminal.

```sh
latch uninstall-agent
```

`uninstall-agent` takes no extra argument. It runs `launchctl bootout` for `gui/<your-uid>/com.latch.daemon`, then deletes that plist. If bootout fails, the plist is left in place.

## 10. Troubleshooting

| What you see | What to do |
| --- | --- |
| `Warning: Tailscale Serve is unsafe; phone connections closed.` | Tailscale is stopped, the CLI could not be read, the proxy is wrong, or Funnel is set in serve status (`Funnel: true` or a truthy `AllowFunnel`). Fix Serve. The daemon stays on loopback. Existing sockets stay up until this check fails. |
| The `tailscale serve --bg ...` line | Serve is readable and is not this proxy. Run the printed command. Do not enable Funnel. |
| No QR | The phone path is down, or this terminal was rejected. Pass `--pair` in a plain TTY after Serve matches. |
| `Pairing requires an admin controlling TTY` | The command is not a TTY, or `TMUX`, `STY`, or `LATCH_SERVED_PTY` is set. Leave tmux and screen. |
| `Latch has no window that can show a code.` | This daemon has no safe startup terminal. Stop the LaunchAgent and start `latch up --pair` or `latch connect` in a plain terminal. |
| `Terminal too small for the QR code: enlarge the window and try again` | Enlarge the terminal window, then press `p` under `latch connect`, or run `latch pair`. Pairing draws the whole QR frame at once, so a window that is large enough shows a clean code. |
| `Latch is already running (control socket active)` | A live daemon holds `~/.latch/control.sock`. Use it, or stop it. |
| The control socket path is unsafe | The path is not your socket. Latch will not delete it. |
| Stale socket after a crash | If the socket is yours and nothing accepts a connection, the next start removes it. |
| `Control socket unreachable; devices removed from disk.` | Revoke wrote `devices.json`. A running daemon drops those sockets within a few seconds. Check `latch devices`. |
| `a startup agent cannot run from source` | Install with `./install.sh` and use the installed `latch`. |
| `Latch must not run as root` | Start it as your user. |
| Refuses to start on the device file | `~/.latch` must be mode `0700` and `devices.json` a regular file mode `0600` of valid JSON. A symlink or corrupt file is not repaired by opening pairing. |

Pairing also refuses a startup terminal that is a Latch PTY or a tmux pane, and a parent process named tmux or screen. An SSH login PTY, zellij, or abduco can still show the QR. These checks do not prove you are at a local monitor.

## 11. Uninstall

1. Ctrl-C the daemon, or remove the agent (section 9).
2. Remove the Tailscale Serve mapping for port 443 so this Mac is no longer published that way.
3. After the daemon is stopped, delete `~/.latch` if you want the device records gone. Deleting the directory does not kill a shell that is still running.
4. If `uninstall-agent` left `~/Library/LaunchAgents/com.latch.daemon.plist` because bootout failed, confirm the plist label is `com.latch.daemon`, then delete that file.

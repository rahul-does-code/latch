# Latch spec (source of truth for all agents)

Latch = phone terminal for a Mac left open. Phone PWA <-> Mac daemon over Tailscale ONLY. No tunnel, no funnel, no ngrok/cloudflared, no public relay.

## Components
- `daemon/` (Node >=22, TypeScript, ESM): runs on the Mac. The v3 section at the end overrides earlier text.
- `src/` (React and Vite web app): phone UI. Existing phases: setup -> scan -> code -> shell. Keep visuals.

## Daemon
- Spawns the user's login shell with `node-pty`. One shared session that survives phone disconnects.
- HTTP + WebSocket server (`ws`). Bind address resolution order: `--host` flag, else Tailscale IPv4 (`tailscale ip -4`), else refuse to start unless `--allow-loopback` (then 127.0.0.1). NEVER 0.0.0.0.
- Reject WebSocket upgrades with a missing/incorrect `Origin` allow-list match (the PWA origin printed at start) to block cross-site WebSocket hijacking.
- Holds `caffeinate -i` while a client is attached or the PTY is alive (macOS only; no-op elsewhere).

## Pairing (security-critical)
1. On start, daemon generates `secret` (32 random bytes, base64url) and `code` (8 random digits, CSPRNG, uniform). Prints QR of `<url>/#s=<secret>` and the code in the terminal.
2. Phone scans the QR, the page asks for the code, sends `POST /pair {secret, code}`.
3. Constant-time comparison. Pairing window: 2 minutes, single use. Max 5 failed attempts total, after which the secret/code are burned and a new pairing must be started.
4. On success the daemon issues a session `token` (32 random bytes). It persists only SHA-256(token) plus metadata (created, last seen, label) in `~/.latch/devices.json` (0600, dir 0700). Commands: `latch devices`, `latch revoke <id>`.
5. WebSocket auth: token sent in the first frame (not in the URL, so it doesn't land in logs). Unauthenticated sockets are closed after 5 s.

## Protocol (WebSocket, JSON text frames; PTY bytes base64 in `data`)
Client -> server: `{t:"auth",token}`, `{t:"input",data}`, `{t:"resize",cols,rows}`, `{t:"ping"}`, `{t:"attach",lastSeq?}`
Server -> client: `{t:"ready",seq,state:"live"|"waiting"}`, `{t:"output",seq,data}`, `{t:"exit",code}`, `{t:"pong"}`, `{t:"error",code,msg}`
- Daemon keeps a scrollback ring buffer (default 256 KiB). On `attach` with `lastSeq` it replays what was missed, else the full buffer.
- Frame size cap 64 KiB. Rate-limit input. Ping every 15 s; drop dead sockets.
- `state:"waiting"` is emitted when the system is about to sleep or the daemon cannot reach the PTY; the UI maps this to the existing "lid closed" state.

## Phone UI
- Replace the fake shell with xterm.js (`@xterm/xterm`, fit addon) plus a key bar: Esc, Ctrl (sticky), Tab, arrows, `|`, `~`, `/`.
- Transport client in `src/lib/transport.ts` implementing the protocol with auto-reconnect, exponential backoff, and `attach(lastSeq)`.
- Store the token in `localStorage` under `latch-device`. "Forget this Mac" clears it.
- Keep the old fake shell only behind `?demo=1`.

## Repo cleanup (track D)
- Remove unused: `src/lib/multiplayer/`, template auth/PGlite/app-data code and migrations, `public/__grok`, related scripts/tests, but only after grep + `npm run typecheck` prove nothing needs them.
- Rename package `app-builder-workspace` -> `latch`. Fix README clone URL and run instructions.

## Non-goals (this round)
Multiple concurrent sessions, file transfer, push notifications, cloud relay, accounts.

(Later change: one-way file viewing was added. See "Showing files" in SECURITY.md.)

## Process rules
- Work only on branch `feat/real-daemon` in this repo. Do NOT commit, push, or run destructive git commands; the overseer commits.
- Do NOT spawn subagents without the overseer's approval.
- Do NOT touch files outside your owned paths.

## Clarifications (added after first agent pass)
- New pairing window: `latch pair` (CLI subcommand, also run by default on `latch start` when no devices are paired) generates a fresh secret+code, 2-minute window, 5-attempt budget. After expiry/burn the daemon keeps running; only `latch pair` opens a new window. Pairing is never available outside an active window.
- PWA origin: `--origin <url>` flag or `LATCH_ORIGIN` env; required; WebSocket upgrades and `POST /pair` must carry exactly that `Origin`. Also serve CORS headers for exactly that origin only. No wildcard.
- Sleep detection (macOS): spawn `pmset -g log`-free approach: poll wall-clock drift every 5 s (a gap >15 s between ticks means the machine slept) and emit `state:"waiting"` then `"live"` on resume. No private APIs.
- Tests must not touch the real `~/.latch`; use `LATCH_HOME` pointing at a temp dir.
- Dependencies are pre-installed by the overseer in `daemon/` (ws, node-pty, qrcode-terminal, typescript, tsx, @types/*). Do not add network-fetched deps; if you need another, say so in the report.

## Security requirements (NORMATIVE; overrides anything above that conflicts)
`docs/THREAT-MODEL.md` section 4 (MUST-FIX) is part of this spec and wins on conflicts. Key points:
- Production: daemon binds 127.0.0.1 only; user runs `tailscale serve` (never funnel) to publish `https://<node>.<tailnet>.ts.net` -> loopback. The PWA is served from that SAME origin and uses wss:// to it. `--origin` is that origin. (An HTTPS page cannot open ws:// to a Tailscale IP; raw-IP plaintext is dev-only.)
- `latch pair` writes QR+code only to a controlling TTY; no secret is created if stdout is not a TTY. No pairing window opens on `latch start`.
- Pairing, WS auth, devices.json, revoke (closes live sockets), scrollback, PTY input validation, host/route restrictions: exactly as in THREAT-MODEL section 4.
- Sections 6 (accepted risks) and 7 (attack-test checklist) of the threat model define what tests must cover.

## Code quality
Normal readable formatting (<=100 cols, one statement per line, short functions, split into modules: pairing.ts, server.ts, pty.ts, store.ts, bind.ts, cli.ts, protocol.ts). Comments only where the security reason is non-obvious.

## v2: multi-session tabs, tmux import, one-command start (NORMATIVE; supersedes the single-session non-goal)
Goal: the phone UI is a tab bar of sessions that persist in the daemon; the user can create, switch, rename, close tabs, and import existing tmux sessions. One command (`latch up`) starts everything.

### Sessions
- Session = { id (16 random bytes hex, unguessable), name (<=40 printable chars), kind: 'native'|'tmux', createdAt, alive, cols, rows }. Max 8 sessions. Each has its own PTY and its own in-memory scrollback ring (256 KiB, wiped on close, daemon exit, and `revoke --all`).
- `native`: login shell as before. `tmux`: runs `tmux attach-session -t <name>` in a PTY via execFile (never a shell string). tmux session names must match ^[A-Za-z0-9._-]{1,64}$ and MUST exist (verified with `tmux has-session -t =<name>`). Never pass -d (do not detach the user's other clients). Closing a tmux tab kills only the attach client, NEVER the tmux session (no kill-session / kill-server anywhere in the code).
- Closing a native tab sends SIGHUP to its shell, then SIGKILL after 3 s.

### Protocol additions (all frames carry `sid` where session-specific; session ids are only accepted from authenticated+attached sockets)
Client -> server: `{t:"list"}`, `{t:"create",name?}`, `{t:"tmuxList"}`, `{t:"import",tmux:string,name?}`, `{t:"attach",sid,lastSeq?}` (per-session), `{t:"input",sid,data}`, `{t:"resize",sid,cols,rows}`, `{t:"close",sid}`, `{t:"rename",sid,name}`.
Server -> client: `{t:"sessions",sessions:[...]}` (metadata only, never scrollback), `{t:"tmuxSessions",names:[...]}`, `{t:"ready",...}`, `{t:"output",sid,seq,data}`, `{t:"exit",sid,code}`, `{t:"error",code,msg}`.
- The existing attach+notify gate applies per socket: no list/create/import/input/resize until the socket has completed its first attach handshake (`{t:"hello"}` replaces the old bare attach as the gate: hello -> synchronous fail-closed notify -> attached). Then per-session attach replays that session's ring only.
- `create`, `import`, and `close` each fire a fail-closed notification before taking effect (same rules as pairing/attach: undelivered => refuse). `rename` and `list` do not.
- Rate limits: 4 create/import/close ops per 10 s per socket; existing input/frame limits apply per socket (not per session).
- `tmuxList` runs `tmux list-sessions -F '#{session_name}'` via execFile with a 2 s timeout, output validated against the name regex (drop non-matching), max 64 names. If tmux is absent, return an empty list and a fixed error code, never the raw stderr.
- Unknown/foreign `sid` => `{t:"error",code:"no_session"}`, uniform, no existence oracle beyond the authenticated owner.

### One-command start and optional login item
- `latch up --origin <url>`: starts the daemon in the current terminal (captures the admin TTY), verifies `tailscale serve` maps https://<magicdns> -> the loopback port (prints the exact `tailscale serve` command if not; never runs `funnel`), then opens a pairing window ONLY if `--pair` is passed or no device is paired (TTY-only, as before).
- `latch install-agent` / `latch uninstall-agent`: OPT-IN launchd LaunchAgent (user-level, never root) that runs the daemon at login with the same constraints (loopback only). It must print what it will write and ask for confirmation interactively; without an admin TTY pairing is impossible by design, so pairing still needs `latch pair` (which the agent-run daemon serves via the control socket by drawing on the TTY of the `latch pair` invocation, not on a captured TTY). Document this clearly. Do not install the agent automatically.

### Security notes the implementation must respect
- A paired phone = full user shell (accepted). tmux import widens reach to the user's existing sessions; list/import/create/close all notify.
- No cross-session leakage: a socket may attach to many sessions, but rings are per session and replay only on explicit per-session attach after the gate.
- No raw stderr, env, or command lines to the phone.
- Sessions survive phone disconnects but not daemon restarts.

### Phone UI
- Tab bar (scrollable) with + (new native tab, or import from the tmux list), long-press/menu for rename and close with confirm; each tab has its own xterm instance and its own lastSeq. Backgrounding covers ALL tabs. The key bar acts on the active tab. `?demo=1` is unchanged (fake shell, no socket).

## v2 SECURITY REQUIREMENTS (NORMATIVE; from Grok design review; these REPLACE any conflicting v2 text above)

Paste these into `docs/SPEC.md` under v2, replacing the conflicting sentences. Threat-model section 4 still wins on pairing, origin, and revoke.

**1. Gate.** Replace the hello paragraph with:

> The first WebSocket frame is only `{t:"auth",token}` with exactly those keys. Until it verifies, every other `t` (including `hello`, `list`, `tmuxList`, `create`, `import`, `attach`, `input`, `resize`, `close`, `rename`, `ping`) closes the socket and does not touch a PTY, a ring, tmux, or notify. After auth, the socket is unattached: the only legal frame is `{t:"hello"}` with exactly the key `t`. `hello` notifies fail-closed (`attach`, device id, peer). On failure the socket is closed and no session metadata is sent. A second `hello` closes the socket. `hello` subscribes to nothing and replays nothing. `ready` carries no session names, ids, or PTY bytes.
>
> After `hello`, `input`, `resize`, and per-session `{t:"attach",sid}` are legal only for a `sid` this socket has subscribed to. `{t:"attach",sid,lastSeq?}` notifies fail-closed before it subscribes (`session-attach`, kind, display name, tmux name if any). On failure it does not read the ring and does not send `output`. Live `output` for sid S is sent only to sockets subscribed to S. `tmuxList`, `list`, `create`, `import`, `rename`, and `close` are rejected before `hello` with one fixed error and with no tmux process started. Unknown `sid`, wrong type, and extra keys: `{t:"error",code:"no_session",msg:"No session"}`, same bytes, no stderr.

**2. Rings, ids, caps.** Replace the session and rate-limit sentences with:

> Each session has its own ring and its own `seq` starting at 0. `lastSeq` selects only that ring. A missing `lastSeq` replays only that ring. Global fanout is forbidden. Rings are process memory, 256 KiB each, wiped on that session’s close, that session’s child exit, daemon exit, and `revoke --all`. PTY bytes are never logged.
> Session ids are 16 CSPRNG bytes, hex, distinct from device ids. Display `name` matches `^[\x20-\x7E]{1,40}$` and is not empty after trim. It is a label only. It is never a tmux argument.
> At most 8 sessions, allocated under one lock. A failed spawn does not consume a slot. At most 8 authenticated sockets per device and 8 unauthenticated sockets total. `create`, `import`, `close`, `rename`, `tmuxList`, `hello`, and per-session `attach` share one budget of 4 per 10 s per device (not per socket); the counter increments before notify. Resize counts toward the existing input budget. tmux CLIs are async, one at a time, 2 s timeout, then SIGKILL of that CLI pid only.

**3. tmux argv.** Replace the tmux bullets with:

> tmux is only these `execFile` argv vectors, never `shell: true`, never a string, child `setsid` so its process group is not the daemon’s and not the tmux server’s. Child env is exactly the login-shell allow-list (`HOME`, `USER`, `LOGNAME`, `SHELL`, `PATH`, `TERM`, `LANG`, `LC_ALL`). `TMUX`, `TMUX_PANE`, and `TMUX_TMPDIR` are unset. Custom `TMUX_TMPDIR` is unsupported.
>
> - list: `tmux`, `list-sessions`, `-F`, `#{session_name}`
> - has: `tmux`, `has-session`, `-t`, `=` + name
> - attach: `tmux`, `attach-session`, `-E`, `-f`, `ignore-size`, `-t`, `=` + name
> - verify: `tmux`, `list-clients`, `-F`, `#{client_pid}\t#{session_name}`
>
> The format arguments are those literals. A format containing `#(`, or any other tmux subcommand (`new-session`, `kill-session`, `kill-server`, `send-keys`, `run-shell`, `source-file`, `start-server`, control mode `-C`, `-d`, `-c`, `-x`), is a spec violation. tmux names match `^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$` (no `.`, `:`, `$`, `%`, `=`, leading `-`). `list-sessions` stdout is split on `\n`; each full line is kept only if it matches that regex; stderr is discarded. Absent tmux or a non-zero exit yields `{t:"tmuxSessions",names:[]}` and `code:"no_tmux"`, fixed `msg`.
> Import notifies with the requested name, then `has-session`, then attach. After the client is up, verify `list-clients` shows this client pid on a session whose name is byte-identical to the request. Otherwise SIGKILL that client pid and report `tmux_failed` with no ring bytes to the phone. Hooks may still `switch-client` later; that residual is accepted only after this check. `-E` and `ignore-size` are mandatory. If that tmux rejects `-f ignore-size`, import fails and no client is left running. Never `-d`. Closing a tmux tab signals only the latch client pid (see kill rules). No `kill-session` and no `kill-server`.

**4. Kill.** Replace the SIGHUP sentence with:

> The only signal target is the pid returned by that session’s `pty.spawn`, after `proc_pidinfo` start time still matches the value recorded at spawn. Native close: notify, reject further input, drop the sid, wipe that ring, close the pty master (kernel SIGHUP to that session’s foreground group), SIGHUP the spawn pid, and if it is still the same process after 3 s, SIGKILL that pid only. tmux close: the same, only the attach-client pid. Never signal `#{pid}`, `#{pane_pid}`, a `pgrep` result, or a process group the daemon did not create with `setsid`/`forkpty`. If start time differs or the pid was already reaped, do not signal. Orphans that called `setsid` survive; that is accepted. `revoke --all` does not use this path on pane pids.

**5. Notify.** Add:

> `create`, `import`, `close`, `hello`, and per-session `attach` notify and wait for success before any spawn, kill, subscribe, or ring read. A failed notify leaves sessions, processes, and rings unchanged. Notification AppleScript source is the constant already in `daemon/src/notify.ts`. Fields travel only as `osascript` argv. Interpolating a name into `-e` is forbidden. Event and name bytes must match the display or tmux regex above or the op is refused with no notify. At most one notify runs at a time so a control-socket `revoke` is not stuck behind a queue of `spawnSync`.

**6. `revoke --all`.** Add:

> `revoke --all` deletes every device hash, terminates every authenticated socket before returning, wipes every ring, and rejects new auth. It does not signal session children and it does not `tmux kill-session`. Latch tmux clients stay up until a later `close`, so the next paired token still sees a live screen; say so in the README. In-flight `create`/`import` that have not yet spawned are cancelled. A spawn that loses the race to revoke is killed with the kill rules and its ring wiped. `revoke <id>` still does not wipe rings while another device remains.

**7. Control socket and `latch pair` without a daemon TTY.** Add:

> The control socket stays mode `0600` under the `0700` `LATCH_HOME`. `umask(077)` before `listen`, `getpeereid` must equal the daemon uid, one request, 4 KiB cap. It never returns a secret, code, or token. `pair` does not take a path string. The CLI opens `/dev/tty` and passes that fd with `SCM_RIGHTS`. The daemon mints a secret only after `isatty` on that fd and after `st_dev`/`st_ino` differ from every latch pty master and slave. On write failure, burn the window. Client-side `LATCH_SERVED_PTY` is not sufficient. `env -u LATCH_SERVED_PTY latch pair` inside a served session must not print a secret. Pairing is refused when `TMUX` or `STY` is set on the `latch pair` process, because import would replay that pane. Same-user malware that passes some other pty is accepted.

**8. LaunchAgent.** Replace the install paragraph with:

> `latch install-agent` is opt-in, interactive, user uid, never root, never `/Library/LaunchDaemons` or `/Library/LaunchAgents`. It refuses a non-tty `/dev/tty` and refuses `LATCH_SERVED_PTY=1`. Confirmation is one line read from `/dev/tty`, not stdin. It prints the exact plist it will write. Path is `~/Library/LaunchAgents/com.latch.daemon.plist`, created `O_NOFOLLOW|O_EXCL` mode `0600`. Label `com.latch.daemon`. `ProgramArguments` is an absolute node binary, an absolute latch entry, then exactly `start`, `--origin`, the already-validated origin, `--port`, and a decimal port. No shell, no `bash -c`, no `-l`, no `latch up`, no `--pair`, no `--allow-loopback`, no `--host`. `EnvironmentVariables` is omitted or a fixed minimal set. It must not copy the installer environment. No `StandardInPath`, `StandardOutPath`, or `StandardErrorPath`. `RunAtLoad` true. `launchctl bootstrap gui/$uid` only for that label. `uninstall-agent` takes no path argument, `bootout` of that label, then unlink of that plist only. Do not install from `latch up` or from first run. A paired shell can still write its own plist; that is the accepted persistence risk.

**9. `latch up` and serve.** Replace the `latch up` bullet with:

> `latch up` is `latch start` plus a read-only serve check plus the pairing rule below. It does not exec `tailscale serve` or `tailscale funnel` (no mutating argv, no `--yes`, no `--bg` applied by latch). The only tailscale execs are `execFile` with a cleared environment: `tailscale`, `status`, `--json` and `tailscale`, `serve`, `status`, `--json`. Discard stderr. Parse with `JSON.parse`. `Self.DNSName`, one trailing dot removed, must equal the origin hostname (ASCII case-fold). Bind `127.0.0.1` and the requested port first; do not hunt for a free port. Then require `Web[<dns>:<originPort>]` (default 443) to have exactly one handler, key `/`, value `Proxy` equal to `http://127.0.0.1:<boundPort>` and no other keys. `TCP[<originPort>]` is `{HTTPS:true}` with no `Funnel` key. If any handler or TCP entry in that JSON has `Funnel: true`, exit before pairing and do not treat the daemon as the phone path. `tailscale funnel status` is not a test: on tailscale 1.104 it prints the same object as serve status when funnel is off. A missing or mismatched serve config prints only this fixed line (port is the integer already bound) and still leaves the daemon on loopback:
>
> `tailscale serve --bg --https=443 http://127.0.0.1:<port>`
>
> Never assemble that line from status JSON or stderr. Pairing opens only when `--pair` is set, or when `devices.json` is valid, not a symlink, mode `0600`, and contains zero devices; stdout is a controlling tty; `LATCH_SERVED_PTY` is unset; `TMUX` and `STY` are unset. A missing file is created empty and does not by itself open a window. Corrupt JSON refuses start and mints no secret. The LaunchAgent must not run `latch up`.

**10. Shared authority.** Add one sentence the UI and the daemon both need:

> Every paired device is a full peer of every session. Tabs are not an ACL. `Forget this Mac` clears every tab’s xterm buffer on that phone only.


### v2 SHOULD-FIX (implement unless infeasible; report if skipped)

- Re-read `serve status --json` every 30 s. If `Funnel` becomes true or the `/` proxy moves, close phone sockets and stop claiming the serve path.
- Poll `list-clients` for each latch tmux pid and detach that client if its session name changes after the import check.
- Cap each websocket send buffer; terminate a slow consumer so 8 live panes cannot grow RAM without bound.
- Reject a second import of the same tmux name while the first client is alive.
- `rename` of a tmux-backed session notifies. It still must not call `tmux rename-session`.
- Hold `caffeinate -i` only while some socket is subscribed to a live session. A bare `hello` does not hold the assertion.
- `osascript` exiting 0 under Focus/DND is not proof the user saw the banner. When an admin TTY exists, require the TTY write as well. Agent installs have no TTY; say that in the README.
- Exact key lists per frame, same style as today’s auth frame (`t,token` only).
- Pin the tmux binary with an absolute path when one exists, same as `/usr/bin/osascript`.


### v2 attack-test checklist (tests must cover these)

- First frame `hello`, `tmuxList`, `import`, `attach` with `sid`, or `close`: socket closed, zero pty bytes, zero tmux execs, zero notify.
- After auth, `tmuxList` / `import` / `input` / `close` before `hello`: fixed error, no tmux exec. `hello` notify failure: no `sessions` payload.
- `hello` then `input` with a valid `sid` and no per-session `attach`: no pty write. `attach` notify failure: no replay. A second socket that only `hello`s receives no `output` for that sid.
- Two sessions, write canary A and canary B. `attach` with the other session’s `lastSeq` does not deliver the wrong canary. `output` always includes the subscribed `sid`.
- Spy `execFile`: import of `ok` uses the exact attach argv including `-E`, `-f`, `ignore-size`, and `-t`, `=ok`. Names `-d`, `foo.bar`, `=x`, `$0`, `a;id`, `$(id)`, and `a\nb` never become argv. A test double that records `shell: true` fails the suite.
- With `TMUX` and `TMUX_TMPDIR` set on the daemon, the child environ has neither, and attach still targets the default socket.
- A second tmux client on a session of known size: after phone `resize`, `display-message -p '#{window_width}'` on the other client is unchanged. Daemon env `SSH_AUTH_SOCK=evil` does not change the session’s `SSH_AUTH_SOCK` (`-E`).
- Hook or test double that `switch-client`s before the first byte: phone gets `tmux_failed` and `list-panes -F '#{pane_pid}'` is unchanged.
- Close of a tmux tab: pane pids and the server pid are alive; only the attach pid dies. Close of a native tab whose pid has exited and been reused (start time changed): the new pid is not signalled. No argv contains `kill-session` or `kill-server`.
- `revoke --all` with two live rings and an open tmux client: both sockets die within 1 s, both rings are empty, pane pids still alive, a new token’s `attach` does not contain the pre-revoke canary.
- Eight sockets on one device: a 5th `create` inside 10 s is refused. Session count never exceeds 8 under parallel `create`. `tmuxList` in a loop does not run more than one tmux CLI at a time.
- `tmuxList` stderr `secret-token` never appears on the socket. Missing tmux returns `no_tmux` and `names:[]`.
- Control socket: JSON response to `pair` does not contain the secret or the code. Pair with the served pty inode is refused and mints nothing. Pair with `TMUX` set is refused. Peer uid mismatch is refused. Socket mode after listen is `0600` even if umask was `0`.
- `install-agent` plist `ProgramArguments` equals the fixed vector; file mode `0600`; no `StandardOutPath`; origin with extra XML does not appear (validator rejects it first). `uninstall-agent ../x` does not unlink `../x`.
- Serve fixture JSON: exact proxy passes; `Funnel:true` on that handler exits; a second handler `/x` fails; proxy `http://127.0.0.1:<other>` fails; proxy `http://localhost:<port>` fails; `funnel status` equal to serve status without `Funnel` does not by itself fail. Printed command is the fixed `serve --bg` line and the process list contains no `tailscale funnel` and no `tailscale serve --bg` spawned by latch.
- `latch up` with corrupt `devices.json`: no listen, no secret. Valid empty file, stdout a pipe: listen, no secret. `LATCH_SERVED_PTY=1`: no secret. Zero devices, real tty, no `TMUX`: one window.


### Phase 2 (NOT in this round): terminal adapters
See docs/TERMINAL-ADAPTERS.md. Do not implement adapters yet; v2 core = sessions + tmux import + latch up + opt-in agent.

## OVERSEER DECISIONS (final review round; these override the NORMATIVE text where they conflict)
1. Pairing TTY: the `pair` control request carries NO path. The daemon draws the QR/code ONLY on the controlling TTY it captured at startup (`latch start|up` in a real terminal), after re-verifying it is still a tty, same uid, and that its dev/ino differ from every latch pty slave (native AND tmux attach clients AND, for imported tmux sessions, every `#{pane_tty}`). No captured TTY => pairing refused (so a LaunchAgent-run daemon cannot pair: the user stops the agent and runs `latch up --pair` in a terminal). SCM_RIGHTS is not available in Node; the startup-captured tty replaces it.
2. LaunchAgent ProgramArguments is [absolute node, absolute tsx entry, absolute src/cli.ts, start, --origin, ORIGIN, --port, PORT]: `tsx` is required to run the TypeScript daemon. Still no shell, no env copy, no std paths, no latch up/--pair/--allow-loopback.
3. UI CSP keeps `style-src 'self' 'unsafe-inline'` (xterm injects styles) and `Cache-Control: no-cache` on static UI files; `/pair` stays `no-store`. Scripts remain `'self'` + hashes only.
4. Process identity for signalling: track child exit via node-pty onExit and never signal after exit; before any signal re-read start time with absolute /bin/ps; a failed/ambiguous read means DO NOT SIGNAL; timers re-check. Residual: same-second pid reuse window, documented.
5. `latch start` (not only `latch up`) must verify serve and Funnel state unless `--allow-loopback`; if it cannot be verified, the daemon accepts no phone connections (fail closed).

## v3: latch connect (NORMATIVE; overrides everything above where they conflict)

1. **Tailscale changes.** Only `latch connect` and `latch stop` (and a phone's drop, through the running connection) change Tailscale. The complete argv list is in `daemon/src/tailscale.ts`: `status --json`, `serve status --json`, `serve --bg --https=<p> http://127.0.0.1:<port>`, `serve --https=<p> off`, `up`, `down`. Never `funnel`, `serve reset`, `--yes` or `--accept-risk`. `latch start` and `latch up` stay read-only.
2. **Serve ownership.** An entry exactly matching Latch's shape for the chosen ports is Latch's. Anything else is never changed. Latch binds its port before publishing and removes the entry before closing the port.
3. **Tailscale ownership.** `down` runs only if Latch ran `up`, during the same boot.
4. **State.** `~/.latch/state.json` (0600) records changes before they are made. It is untrusted: it may only cause actions that reduce access, each checked against the live system.
5. **Stop.** `keep` holds `caffeinate -is -w <pid>` and keeps serving; it survives SIGHUP. `drop`, SIGTERM, and SIGHUP before keep, undo in this order: tell phones, remove Serve, close the server and shells, Tailscale down if owned, restore sleep. Every step is attempted.
6. **Closed lid.** Opt-in, at the Mac only. One `sudo -b /bin/sh -c <constant>` watchdog sets `pmset disablesleep 1` and restores 0 on release file, daemon exit, signal, or battery at or below 15%. A setting Latch did not change is never altered. The daemon itself never runs as root.
7. **Phone control.** `{t:"disconnect",mode:"keep"|"drop"}` from an authenticated, attached socket. `keep` requires a delivered notification; `drop` notifies without blocking. `latch start` daemons answer `unsupported`. The server sends `{t:"closing",mode}` and the phone does not reconnect until asked.
8. **Pairing.** `latch connect` opens a window when no phone is paired, or with `--pair`, under the unchanged terminal rules. After a hangup in keep mode, pairing is unavailable and notifications fall back to banners.
9. **Startup agent.** ProgramArguments is [absolute node, absolute compiled cli.js, start, --origin, ORIGIN, --port, PORT]; installation from TypeScript source is refused.

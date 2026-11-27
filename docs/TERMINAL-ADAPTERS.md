# Desktop terminal adapters for Latch

Research date: 2026-11-16. Scope: an independent local process on macOS, targeting **already open** terminals. Sources are vendor documentation, vendor repositories, or Apple's installed scripting dictionary. Current documentation is a point-in-time observation, not a promise about every older release. **UNVERIFIED** means no suitable official source was found; it does not prove impossibility. Introduction versions are explicitly marked UNVERIFIED when the sources do not establish them. This is research, not an implementation or a change to the normative Latch spec.

A desktop terminal owns its PTY master. Knowing the slave TTY or a process ID does not transfer ownership or provide a safe, lossless tap of the existing output. A tmux session is independently attachable only if the workload is already in tmux; Latch cannot retroactively turn an arbitrary running terminal into tmux.

## Capability matrix

`Y` = supported as qualified below; `U` = UNVERIFIED; `P` = polling rendered snapshots; `S` = screen-change notifications, not a PTY byte stream. Metadata columns are separate: TTY / PID / cwd. All rows use explicit target IDs where available; none should rely on whatever happens to be focused.

| App | Enumerate | Screen / history | Send to existing terminal | Live | TTY / PID / cwd | Practical outcome |
| --- | --- | --- | --- | --- | --- | --- |
| Ghostty 1.4 | windows, tabs, splits | U / U | text and key events | U | Y / foreground / Y | Control/metadata only; tmux for interactive mirror |
| iTerm2 API | windows, tabs, sessions | Y / Y | Y | S | Y / root and foreground / Y | Best screen mirror |
| Terminal.app 2.15 | windows, tabs | Y / Y | command execution; arbitrary keys U | P | Y / U / U | Read-only polling prototype; tmux for interactive use |
| kitty | windows, tabs, kitty windows | Y / Y | text and keys | P | U / Y / Y | Polling mirror |
| WezTerm | windows, tabs, panes | Y / Y | text | P | U / U / Y | Polling mirror |
| Alacritty | terminal enumeration U | U / U | U | U | U / U / U | tmux |
| Warp | terminal enumeration U | U / U | U | U | U / U / U | tmux where supported by the workload |
| VS Code | extension: terminals | U / U | extension: text | per-command raw output only | U / process / conditional cwd | Extension experiment; tmux for general mirror |

## Evidence and app-specific behavior

### Ghostty

[Ghostty AppleScript documentation](https://ghostty.org/docs/features/applescript), as of 2026-11-16: AppleScript arrived in **1.3.0**. The dictionary enumerates windows, tabs, and terminal split panes, with terminal IDs, names and working directories. `input text` is paste-style and `send key` supplies press/release and modifiers; it is not equivalent to a general PTY byte input API. AppleScript is enabled by default; `macos-applescript = false` disables it. An external caller needs macOS Automation consent for Ghostty; Accessibility is not required for the documented AppleScript commands.

[Ghostty 1.4.0 release notes](https://ghostty.org/docs/install/release-notes/1-4-0), released 2026-10-27, add `tty` and the **foreground** process `pid`; these are not available via the 1.3 dictionary. The [1.3.1 notes](https://ghostty.org/docs/install/release-notes/1-3-1), 2026-03-13, fix tab selection unexpectedly activating Ghostty. Cwd can reflect reported terminal state and must not be assumed to describe a remote shell's local filesystem.

Screen contents, scrollback, screen-change notifications and an external raw-output stream are **UNVERIFIED** in the documented AppleScript interface. A shipped, documented external remote-control socket/IPC for these capabilities is also **UNVERIFIED**: [the upstream API discussion](https://github.com/ghostty-org/ghostty/discussions/2353) contains proposals and experimental branches, not evidence of a released socket. Ghostty's [1.2.0 notes](https://ghostty.org/docs/install/release-notes/1-2-0), 2025-09-15, describe Shortcuts and future cross-platform API plans; Shortcuts alone does not establish screen reading. Do not advertise a Ghostty mirror based on PID, TTY, Shortcuts, or proposed IPC.

### iTerm2

The [Python API 0.26 session documentation](https://iterm2.com/python-api/session.html) describes session enumeration through the app hierarchy, `async_get_screen_contents`, ranged `async_get_contents` for history, and `async_send_text`. Use `suppress_broadcast=True` to avoid sending to other panes when broadcast input is enabled. Get line information and history inside a transaction: history can overflow and lines can disappear. The [screen API 0.26](https://iterm2.com/python-api/screen.html) provides `ScreenStreamer` change notifications and optional styled screen contents; it streams **screen states**, not original output bytes. The [3.7 variable reference](https://iterm2.com/3.7/documentation-variables.html) documents `tty`, root `pid`, foreground `jobPid`, and `path`; `path` without shell integration does not follow a remote SSH directory. Feature-specific introduction versions are **UNVERIFIED**; API documentation version 0.26 is the evidence baseline, not the iTerm2 app version.

Enable **General > Magic > Enable Python API**. In [iTerm2 3.4.0+ security documentation](https://iterm2.com/python-api-auth.html), the API is disabled by default and uses a local Unix socket; an external client obtains its authentication cookie using AppleScript, normally triggering Automation permission. Scripts launched by iTerm2 receive a cookie through their environment. Avoid the documented admin-only option to allow all apps to connect. No Accessibility permission is needed for the documented API. Denial, missing app, disabled API, disconnect and old runtime must be surfaced as unavailable, not silently bypassed.

### Terminal.app

Apple's [Terminal automation guide](https://support.apple.com/guide/terminal/automate-tasks-using-applescript-and-terminal-trml1003/mac), current on 2026-11-16, directs users to Terminal's AppleScript dictionary. The Apple-supplied dictionary inspected locally using `sdef /System/Applications/Utilities/Terminal.app` is Terminal **2.15 on macOS 26.5.2**: window elements contain tabs; each tab has `contents` (visible text), `history` (scrolling buffer), `tty`, and `processes` (names). `do script` targets a tab or window and **runs a shell command**. It is not verified as transparent arbitrary keystroke delivery to vim, password prompts, or other active programs. Tab PID, cwd, an event stream, and introduction versions are **UNVERIFIED**. Polling is possible; a lossless stream is not established. The installed dictionary is authoritative for that local version; consult the installed dictionary on other versions.

AppleScript requires Automation authorization for Terminal. A separate GUI-keystroke workaround via System Events requires Accessibility authorization, focus and possibly Automation authorization for System Events; targeted, background-safe keystrokes and reliable full-screen reading via that route are **UNVERIFIED**. [Apple's UI scripting guide](https://developer.apple.com/library/archive/documentation/LanguagesUtilities/Conceptual/MacAutomationScriptingGuide/AutomatetheUserInterface.html), 2016 archive, documents the general Accessibility permission, not a guarantee of any terminal's AX tree.

### kitty

[kitty remote control documentation](https://sw.kovidgoyal.net/kitty/remote-control/), current 2026-11-16, documents `kitten @ ls` JSON with OS windows, tabs, kitty windows, PID and cwd; `get-text` supports screen, scrollback and alternate screen, optional ANSI styling and cursor data; `send-text` and `send-key` target a window. TTY and external output subscription are **UNVERIFIED**. Polling snapshots is feasible. `send-text` explicitly does not report whether any target received the text: do not claim delivery based on command success. Snapshots with ANSI are reconstructed screen representations, not original bytes.

For an independent process configure a Unix `listen_on` / `--listen-on` socket and remote control; the default is disabled. Prefer `allow_remote_control password` and a dedicated `remote_control_password` limited to `ls`, `get-text`, `send-text` and, if needed, `send-key`, with protected credentials and socket. Password-based granular permissions were added in **0.26.0**; earlier introduction versions for individual commands and socket support are **UNVERIFIED**. `socket-only` accepts socket commands without per-command authentication and `yes` grants broad control; do not recommend either as the default. See [configuration](https://sw.kovidgoyal.net/kitty/conf.html) and [protocol](https://sw.kovidgoyal.net/kitty/rc_protocol/) (current 2026-11-16). No Automation or Accessibility permission is inherent to socket access. Configuration/restart and discovery of the correct instance must be handled explicitly.

### WezTerm

[WezTerm CLI list](https://wezterm.org/cli/cli/list.html), current 2026-11-16, returns window/tab/pane IDs, size, title and cwd, with JSON available since **20220624-141144-bd1b7c5d**. [get-text](https://wezterm.org/cli/cli/get-text.html) is available since **20230320-124340-559cb7b0**, including negative scrollback line indices and optional reconstructed style escapes. [send-text](https://wezterm.org/cli/cli/send-text.html) targets a pane and defaults to paste behavior; `--no-paste` is available since **20220624-141144-bd1b7c5d**. Introduction of the basic send command is **UNVERIFIED**. TTY, PID, and an external output subscription are **UNVERIFIED**; poll screen snapshots.

The [CLI targeting rules](https://wezterm.org/cli/cli/index.html), current 2026-11-16, use `WEZTERM_UNIX_SOCKET`, configured mux domains, or a discovered running GUI; multiple instances can exist. No extra opt-in flag for a discoverable GUI is documented there; a specific deployment's socket access and instance discovery must be checked. Automation/Accessibility TCC is not inherent to CLI/socket usage. Never omit `--pane-id` and accidentally target the most recently focused pane.

### Alacritty

The upstream [CLI completion source](https://github.com/alacritty/alacritty/blob/master/extra/completions/alacritty.bash) and [feature documentation](https://github.com/alacritty/alacritty/blob/master/docs/features.md), examined 2026-11-16, establish an IPC/`alacritty msg` mechanism for operations such as window creation and configuration; they do not establish list/read/send to an existing terminal. The [changelog](https://github.com/alacritty/alacritty/blob/master/CHANGELOG.md) records macOS tab bindings in **0.13.0**, which is not an external tab API. Enumeration, screen/history, targeted input, output stream and TTY/PID/cwd mapping are **UNVERIFIED**; IPC introduction version is **UNVERIFIED**. No Automation/Accessibility permission is inherent to Unix socket IPC; permissions for an AX fallback depend on the method and actual exposed UI, which is **UNVERIFIED**. Do not infer a mirror from the socket's existence.

### Warp

The upstream [existing-tab API request](https://github.com/warpdotdev/warp/issues/11176), opened 2026-05-18, asks for external enumeration and targeting; it is a user report, not a definitive vendor API specification. Existing-tab enumeration, screen/history, targeted input, live output, TTY/PID/cwd and a relevant local socket are **UNVERIFIED**, as are introduction versions and app-specific configuration. The [Warp CLI documentation source](https://github.com/warpdotdev/docs/blob/main/src/content/docs/reference/cli/index.mdx), current 2026-11-16, describes agent management; do not mistake it for an existing-terminal API. AX UI scripting would require Accessibility, and System Events may also require Automation; stable tab mapping and readable content through AX are **UNVERIFIED**. Skip an adapter unless Warp publishes an adequate interface.

### VS Code integrated terminal

An independent process needs a cooperating installed and activated extension and a separately designed authenticated local bridge; the [stable extension API](https://code.visualstudio.com/api/references/vscode-api), current 2026-11-16, exposes `window.terminals`, terminal `processId`, `sendText(text, false)`, and shell integration state. This enumerates terminals in the extension host's scope, not a guaranteed global inventory across all VS Code windows or remote hosts. TTY and arbitrary screen/scrollback reads are **UNVERIFIED**. Cwd depends on shell integration and can be a remote URI. `sendText` defaults to executing by appending a newline; pass `false` when execution is not intended. Equivalence to arbitrary physical key events is **UNVERIFIED**.

The [1.93 release notes](https://code.visualstudio.com/updates/v1_93/), August 2024, introduced the stable shell integration execution API: `TerminalShellExecution.read()` returns raw output including escape sequences for a detected command, beginning only after `read()` is called. This is not a continuous stream for all existing terminal activity, nor historical output; an already-running command may have been missed. [Shell integration](https://code.visualstudio.com/docs/terminal/shell-integration), current 2026-11-16, normally injects supported shell scripts automatically but can fail for complex setups or SSH; remote extension hosts complicate a local bridge. First versions of terminal enumeration, PID and sendText are **UNVERIFIED**. A socket bridge itself has no inherent Automation/Accessibility prompt; its permissions, installation, lifecycle and authentication must be designed, not assumed.

## Proposed Latch adapter boundary

Keep native and tmux PTYs on the existing byte-stream protocol. Add a separately negotiated mirror session kind; a desktop pane remains owned by its terminal. Do not substitute screen snapshots for `{t:"output"}` PTY bytes or replay snapshots as if they were output deltas.

```ts
interface DesktopAdapter {
  list(): Promise<DesktopTarget[]>;
  snapshot(id: string): Promise<ScreenSnapshot>;
  sendText(id: string, text: string): Promise<void>;
  stream?(id: string, onChange: (snapshot: ScreenSnapshot) => void): Promise<Stop>;
  poll?(id: string): Promise<ScreenSnapshot>;
}
```

Use optional capability flags for history, styles, cursor, key events and delivery acknowledgements; a read-only adapter must reject `sendText`, not fake it. Identify targets with adapter instance plus opaque stable upstream pane/session ID, remap to random Latch session IDs, and revalidate on every operation; stale targets fail closed. Bound sizes, timeouts and polling rate, stop polling when no authorized client is attached, avoid overlapping polls, and publish snapshot revisions with dimensions and explicit replacement semantics. iTerm2 gets screen-change events; kitty and WezTerm get bounded polling. Terminal.app could support read-only polling, while its `do script` does not satisfy general `sendText`. Ghostty currently supports a discovery/control-only experiment but cannot meet `snapshot`; use tmux for a full interaction. Alacritty and Warp are tmux-only for a supported mirror. VS Code is a separate extension experiment, not a general mirror.

Rendered screen/scrollback text obtained via automation is **not the application's original byte stream**. Some APIs can return reconstructed ANSI colors or style attributes, and kitty can return cursor information, but those do not reconstruct all terminal state, images, timing, hidden output, modes, or every update. Polling misses intermediate frames and output overwritten between polls. Full-screen cursor applications such as vim and top require correct screen replacement, cursor and input-mode handling; text appended to xterm will be wrong, and even a carefully built mirror may be incomplete. VS Code's per-command `read()` is the qualified raw-data exception, and still cannot reconstruct an already running session's past.

## Security and integration constraints

A paired phone already has the user's shell under the existing threat model, but importing expands practical access to **existing** authenticated SSH sessions, privileged prompts, current command state, secrets visible on screens and scrollback, and other panes. It can send input into programs without creating a new shell. Desktop APIs can also grant the daemon far broader control than Latch exposes: iTerm2's cookie and unrestricted kitty/WezTerm sockets can manipulate many sessions, create processes or alter configuration. Terminal/Ghostty Automation grants app-wide capabilities; Accessibility can control unrelated apps and is broader still. Credentials, socket paths and API payloads must remain local and protected, never sent to the phone. Treat local socket access and companion extensions as separate trust boundaries; avoid TCP exposure, shared or world-accessible sockets, and the iTerm2 authentication bypass.

[Apple's 2019 Automation explanation](https://developer.apple.com/videos/play/wwdc2019/701/) describes per-sender/target consent, and [Apple's permissions documentation](https://developer.apple.com/documentation/Xcode/resetting-access-to-protected-resources-in-macos) identifies AppleEvents and Accessibility as separate TCC services. The actual responsible executable, signed helper, LaunchAgent and host app attribution must be tested on supported macOS versions; a headless daemon cannot assume a prompt can be answered. Explain the precise consent on the Mac, handle denial explicitly, and never require Accessibility as a silent fallback. Bundled/hardened Apple-event senders may need the [Apple Events entitlement](https://developer.apple.com/documentation/bundleresources/security-entitlements) and usage description as applicable.

Preserve SPEC's loopback-only daemon, same-origin Tailscale Serve, pairing, device revocation, attach gate, fail-closed notifications and per-session isolation. Extend authorization and notifications explicitly for discovery/import and control; permission in macOS is not permission to expose every tab automatically. Require an explicit per-target import, show the target and capabilities on the Mac/phone, and stop observation on detach/revocation. Cap stored snapshots and clear them on close, revoke-all and daemon exit; do not log contents, credentials, raw stderr, environment or command lines. Imported tabs should never be killed when their Latch mirror closes. Define behavior for owner disconnects, application restarts, changed IDs and permission revocation.

Titles, cwd, hostnames and terminal names can be controlled by terminal programs or remote hosts. Treat them as hostile data: bound length, remove control/bidi characters as appropriate, render as text, never interpolate into shell, AppleScript source, HTML, terminal escape sequences, or filesystem paths; use argument arrays, structured Apple events, and validated numeric/opaque IDs. Do not use title or cwd as identity. Treat snapshot text and reconstructed escape sequences as untrusted too: never execute embedded terminal controls blindly in the phone UI; filter or render a structured cell model to avoid clipboard, hyperlink, title and other escape-sequence side effects.

## Build order

1. **iTerm2:** best complete screen mirror, explicit consent and event-driven updates; invest in snapshot protocol and style/cursor limitations first.
2. **WezTerm:** JSON discovery and simple documented socket-backed CLI; polling and version gate required.
3. **kitty:** powerful snapshots and key control, but deliberate socket/password configuration and unacknowledged sends add friction.
4. **Ghostty:** prioritize a small opt-in discovery/control prototype only if there is product value without readable contents; otherwise wait for a documented screen API and recommend tmux today.
5. **Terminal.app:** optional read-only snapshot experiment; command execution is not terminal input. Prefer tmux for interaction.
6. **VS Code:** defer; an extension and bridge add deployment/security work, and stable APIs do not expose a general current screen.
7. **Alacritty and Warp:** skip dedicated adapters until official interfaces support targeted enumeration, reading and input; use existing tmux import when the session is actually in tmux.

I'll read the spec and produce the threat model from it.# Latch threat model

Latch gives a phone a login shell as the macOS user. Any authentication bypass, token theft, or pairing bypass is remote code execution with that user's files, keychain (when unlocked), messages, photos, SSH keys, and the ability to persist. The daemon is not a sandbox.

## 1. Assets, boundaries, attackers

### Assets

- The macOS user account. The PTY is that user's login shell. Home-directory files (photos, message databases, mail, SSH keys, browser profiles, password-manager files) are readable while the screen is locked. `security` can read the login keychain while it is unlocked. A shell can persist (`LaunchAgents`, `~/.ssh/authorized_keys`, shell rc).
- The live PTY and its scrollback. Typed commands and command output include secrets. Default scrollback is 256 KiB, replayed to every attached token.
- Pairing secret (32 bytes), 8-digit code, and session tokens. A token is a bearer credential for that shell until revoked.
- `~/.latch/devices.json` (token hashes, device ids, labels, last seen).
- The Mac's reachability on the tailnet (who can open the port and attempt pairing or hit pre-auth bugs).
- The phone copy of the token in `localStorage` under `latch-device`.

### Trust boundaries

| Boundary | What crosses it | What is enforced there |
| --- | --- | --- |
| Mac screen during `latch pair` | Secret in the QR, code in the terminal | Anyone who can read both and reach the port can enroll |
| Daemon admin TTY vs served PTY | QR and code must stay on the admin TTY | Spec does not require this split |
| Tailnet vs the rest of the network | All daemon traffic | WireGuard. This is the only network boundary |
| Phone PWA origin vs other web origins | `Origin` on `POST /pair` and WebSocket upgrade | Browsers set `Origin` and scripts cannot override it. Non-browser clients send any `Origin` they want |
| Paired vs unpaired | First WebSocket frame `{"t":"auth","token"}` | Bearer token. No device binding, no expiry |
| PWA JavaScript vs the phone OS | Token in `localStorage` | Any script on the PWA origin can read it |
| Daemon process vs the rest of the user | Shell, scrollback, raw token at verify time | Same uid. No sandbox |

Screen lock, `state:"waiting"`, and lid-close are not boundaries. The shell keeps running for a logged-in user, and it resumes after sleep without asking for the token again.

### Attackers

- **Other device on the tailnet.** Can open TCP to whatever the daemon binds, or to `tailscale serve`. Can set `Origin`, `Host`, and any header. Does not have the phone's `localStorage`. Does not see WireGuard traffic between the phone and the Mac. This includes family and company tailnets, not a single-user fantasy.
- **Malicious website in the phone browser.** The phone routes tailnet addresses, so the page can try to connect to the Mac. It cannot read the PWA's `localStorage`, and it cannot set `Origin` to the PWA origin. It can probe pre-auth routes, burn pairing attempts, exploit pre-auth bugs, and clickjack the PWA if framing is allowed. Assume it can learn the tailnet address (user, QR, or WebRTC host candidates). Do not rely on Private Network Access or on Safari "local network" prompts; they differ by browser and do not exist for non-browser clients.
- **Someone photographing the QR or the code.** A crop of the QR yields the secret. A photo or video of the terminal during the window usually yields the secret and the code together, because the spec prints both on one screen. The photo is useful only if the attacker can also reach the port (they are already on the tailnet, they have the phone, or the port is published).
- **Stolen or lost phone.** If it is unlocked, the PWA still holds the token and the Tailscale app still routes. If it is locked and has a passcode, iOS disk encryption holds until they unlock it. Erasing the phone does not revoke the token. A Finder/iCloud backup of website data can carry `localStorage`.
- **Local malware on the Mac, same user.** Can ptrace the daemon, read the TTY, rewrite `devices.json`, inject into the PTY, or skip Latch and read the files directly. `0600` does not stop the same uid. Treat this attacker as already owning the account. The daemon's job against them is only to not make a second, quieter hole (secrets in world-readable logs).
- **Network observer.** On a real Tailscale path (including DERP) they see that the device is online, not payloads, not the token, not keystrokes. On a cleartext tunnel, LAN bind, or `tailscale funnel` in front of plaintext HTTP, they see `POST /pair` (secret and code) and the first WebSocket frame (token) and every keystroke after it.

## 2. What cannot work as written

**An HTTPS phone PWA cannot open the daemon's WebSocket.** The spec binds plaintext `ws://` on the Tailscale IPv4 and requires a separate PWA `--origin`. Browsers block active mixed content: a page loaded over `https://` cannot open `ws://100.x.y.z` (or any other non-loopback `ws://`). There is no user bypass on iOS Safari. `100.64.0.0/10` is not the localhost exception. You also cannot get a publicly trusted certificate for a raw Tailscale IP, so "just add TLS on the IP" fails name checks.

The all-HTTP fallback (`http://100.x` serving the UI and `ws://` same-origin) is inside WireGuard, so a path observer does not see it, but it is not a secure context. iOS will not install it as a PWA with a service worker. The spec's product is a PWA. Neither combination connects.

**Minimal fix that does work:** the daemon binds `127.0.0.1` only. `tailscale serve` (never `funnel`) publishes `https://<magicdns>.ts.net` to the tailnet, with a normal WebPKI certificate, reverse-proxying to that loopback port. The phone loads that HTTPS origin and opens `wss://` to the same origin. Set `--origin` to that exact origin. Do not add a second public host.

A split design (PWA on a public HTTPS host, daemon at `wss://<magicdns>`) can connect, and it is the wrong product. The public host's JavaScript can read the fragment secret and the `localStorage` token. One XSS there is a shell on every Mac that paired through that origin. Shared template hosting (this repo ships `vercel.json`) is that bug at scale.

**`Tailscale (or tunnel)` cannot stay.** An arbitrary tunnel is a trusted third party sitting on cleartext HTTP, and it is often on the public internet. That observer gets the pairing secret, the code, the token, and the shell. Strike it.

**`Origin` is not authentication.** It stops a browser page whose origin is not the allow-list from using the victim's browser as a client. `curl`, a tailnet peer, and malware set `Origin` to whatever `--origin` is. The token is what stops them. The token is not what stops a drive-by from hitting a pre-auth bug, because the drive-by has no token and still has a TCP path. Both controls are required. Neither helps a stolen phone: its requests are a legitimate origin plus a legitimate token.

**Printing the QR and the code in "the terminal" enrolls anyone who can see that screen and reach the port.** The 8-digit code is not a second factor against that photo. It is a second factor only against someone who got the QR payload without the digits (forwarded QR image, scanner history, browser history of the fragment).

**Auto-opening a pairing window on `latch start` when `devices.json` is missing or unreadable will write a live secret to launchd/log stdout** if start is non-interactive. A corrupt file must not look like "no devices" and mint a new secret.

## 3. Threat table

| Threat | Attack path | Severity | Spec's mitigation | GAP | Required fix |
| --- | --- | --- | --- | --- | --- |
| HTTPS PWA cannot reach the daemon; the insecure workaround becomes the design | Phone loads the PWA over HTTPS. `new WebSocket("ws://100.x:port")` is blocked as mixed content. Implementer binds `--host` to a LAN IP, uses `funnel`, or terminates TLS on a public name they also serve the UI from | Critical | Bind Tailscale IPv4, plaintext `ws`, separate `--origin`. No TLS, no `wss`, no `tailscale serve` | Does not connect. A public split origin that "fixes" it puts that origin's XSS in the shell's trust boundary | Rewrite transport to loopback + `tailscale serve` HTTPS/WSS, same origin. Forbid `funnel` and non-Tailscale tunnels |
| Cleartext shell off the tailnet | `--host` is consulted first and is not constrained. Spec allows "or tunnel". `0.0.0.0` is forbidden in prose and not validated. `tailscale ip -4` output is not required to match `100.64.0.0/10` | Critical | "NEVER 0.0.0.0". Refuse to start if Tailscale IP is missing, unless `--allow-loopback` | `--host 0.0.0.0` or `--host <lan>` is a conforming reading. A hijacked `tailscale` on `PATH`, or a multi-line `ip -4`, can bind the wrong address. A tunnel operator sees secret, code, token, and keystrokes | Reject every address outside `100.64.0.0/10` except `127.0.0.1` with the loopback flag. Production phone path is loopback behind `tailscale serve` only. Fail closed on unexpected `tailscale ip` output. Delete the tunnel option |
| Pre-auth WebSocket is wired like a session | Client sends `attach`, `input`, or `resize` before `auth`, or the server emits scrollback on upgrade. A tailnet peer, or a malicious page if `Origin` is wrong, reads 256 KiB of secrets or writes to the PTY | Critical | Token in the first frame. Unauthenticated sockets closed after 5 s. `Origin` checked on upgrade | The message list does not say that every non-auth frame is ignored. Nothing says the 5 s timer starts at accept and is not refreshed by junk. Nothing caps unauthenticated sockets. `Origin` is bypassed by any non-browser | Accept loop: drop the socket unless the first frame is a single auth object and it verifies. No PTY write, no scrollback read, no `ready`, before that. Deadline is 5 s from accept. Cap unauthenticated sockets |
| 8-digit code treated as a secret, or the cap implemented so it is not a cap | Secret is known (photo of QR, history, log). Attacker `POST /pair` from the tailnet. Space is `10^8` (26.6 bits). Five guesses are `5×10^-8`. Without a global cap, ~1000 req/s exhausts the space in about a day | High if the cap is wrong; acceptable if the cap is real | CSPRNG, uniform, 8 digits; constant-time compare; 2-minute window; 5 failed attempts then burn; single use; pairing only inside the window | 26.6 bits stops nobody by itself. The spec does not say the counter is one in-memory integer, mutated before any `await`, shared by every connection, incremented on malformed bodies and length mismatches, and immune to a burst that all read `attempts == 0`. It does not say leading zeros survive (integer parse collapses `00000123`). It does not say one success can mint only one token | Spell the atomic budget in the spec (section 4). Code is a zero-padded 8-digit string, `crypto.randomInt(0, 1e8)`, compared as part of one `timingSafeEqual`, never `===` and never `Number(code)` |
| Wall clock extends the pairing window | NTP step or `settimeofday` backward while the window is open. A tailnet peer who already extracted the secret keeps guessing past two minutes, or the window lasts until the clock catches up | Medium | "Pairing window: 2 minutes" | No clock source. A wall-clock deadline moves | Deadline is `process.hrtime.bigint()` (monotonic) taken when the code is displayed. Wall clock is for log lines only |
| One photo of `latch pair` enrolls a permanent device | QR encodes `<url>/#s=<secret>`. The code is printed next to it. A tailnet peer photographs the screen, `POST /pair` within two minutes, receives a token with no expiry | High | Code is not in the QR. Window is two minutes and single use. 5 wrong guesses burn it | Against a photo of the whole TTY, the split does nothing: both factors are on one screen. The resulting token lives until someone thinks to revoke it. Success is easy to miss because the PTY is not the admin TTY | Keep the code out of the QR (already). Erase both from the TTY on success, expiry, and burn. On success, notify on the Mac outside the PTY before the token is useful for input. Document that screen access during the window is permanent enrollment |
| `latch pair` leaks the secret and the code | Stdout is a pipe, launchd log, `tee`, asciinema, or the served PTY (user ran pair inside the shell, or the daemon writes the banner into the ring). `ps` shows argv. Crash logs include stdout. The secret is still on the TTY scrollback after the window | High | "Prints QR and the code in the terminal" | "The terminal" is ambiguous. No `isatty` refusal, no ban on argv/env, no ban on the PTY ring, no erase on expiry. Auto-pair on non-interactive start writes a live secret into whatever captures stdout | `latch pair` prints only to a controlling TTY and refuses otherwise. Never argv, env, PTY, scrollback, or a log line. Overwrite the TTY region when the window ends. Missing or corrupt `devices.json` does not auto-open a window unless stdout is a TTY and the file is valid and empty |
| Fragment secret leaves the machine | QR opens `<url>/#s=<secret>`. The fragment is not sent on the HTTP request (that part is right). It is stored in browser history immediately, before `replaceState`, and Safari can sync history. Any script on that origin can read `location.hash`. A query-string "cleanup" would put the secret in Referer and in server logs | Medium | Fragment, not query. 32-byte secret. Code still required | No strip, no `Referrer-Policy`, no ban on third-party scripts. History gets the secret even if JS later strips it. The 2-minute burn limits the damage to the window, plus whatever that origin's JS does with the POST response token | Same-origin PWA. First script strips the hash with `replaceState`. `Referrer-Policy: no-referrer`. No third-party scripts. Reject a secret that arrived in the query string. Hash only the fixed 43-character base64url value |
| `Origin` allow-list misunderstood | Builder treats `Origin` as the thing that stops tailnet peers, or checks it with `startsWith` / a regex / `includes`. `https://good.example` matches `https://good.example.evil` or `https://good.example.evil.com`. `Origin: null` (sandboxed iframe, `data:` URL) is allowed. Port and scheme are ignored | High only if it becomes the auth check or the match is fuzzy; otherwise the token still holds | Exact `--origin` / `LATCH_ORIGIN` on WebSocket upgrade and `POST /pair`. CORS for that origin, no wildcard. Missing `Origin` rejected | Does not stop non-browser clients, stolen phones, XSS on the allowed origin, or a localhost allow-list (every machine's `http://localhost:3000` is the same origin string). Fuzzy match is an easy reading of "allow-list match" | Byte-for-byte equality with one serialized origin (`scheme, host, port`). Reject missing and `null`. Document that spoofing `Origin` is expected and is not a bug. Localhost origins are dev-only and refuse to start if the listener is not loopback |
| DNS rebinding from a page on the phone | Attacker DNS flips `evil.com` to the Mac's Tailscale IP. The phone browser connects. `Host` and `Origin` are `evil.com`. The page then hits `POST /pair` or the upgrade | Medium | `Origin` exact match on the two routes that matter, which rejects `evil.com` | No `Host` check. Any later route that forgets `Origin` is reachable. Plaintext `ws://` has no certificate name to fail. (HTTPS via `tailscale serve` fails the rebinding at the certificate, which is a reason to require serve, not a reason to skip `Host`) | Allow-list `Host` to the bound name (MagicDNS host behind serve, or the numeric IP in dev). Reject everything else. Default-deny routes |
| Token in the first frame is logged, reflected, or accepted in the URL | Spec correctly keeps the token out of the URL, so it misses access logs and `Referer`. A debug log of frames, an error string that echoes `msg`, or a "convenience" `?token=` puts 32 bytes back in the clear. The phone stores it in `localStorage` | High if logged or moved into the URL; the frame itself is the right place | First frame, not the URL. 32 random bytes. Only SHA-256 persisted. Socket closed after 5 s if unauthenticated | No ban on logging frames. No ban on a query-string fallback. No `Cache-Control: no-store` on the pair response. Verify algorithm is not spelled (hash the raw 32 bytes, `timingSafeEqual` the digests, no raw-token fallback) | Specify the pair response and the verify steps. Forbidden: token in URL, cookie, argv, env, logs, error `msg` |
| `devices.json` is the wrong file, mode, or parse | Hash file is created `0644` then chmodded, written via a symlink, or pretty-printed to `/tmp` and renamed. A crash leaves truncated JSON. On restart the daemon treats that as "no devices" and opens pairing. A verify bug falls back to comparing the raw token. `latch revoke <id>` uses a token prefix, so the id lands in shell history | Medium (same-user malware already wins; other users and log collectors do not) | Only SHA-256(token) plus metadata. File `0600`, directory `0700`. `LATCH_HOME` for tests | SHA-256 of a 32-byte token is the right hash (no salt, no slow hash). The gap is creation, symlinks, atomic replace, fail-closed parse, which bytes are hashed, and id independence. Revoke is not specified to drop live sockets | Create dir `0700` and file `0600` with `O_NOFOLLOW` and `O_EXCL`, write a temp file in that directory, `fsync`, rename. Corrupt or symlink: refuse to start, do not mint a pairing secret. Ids are random and disjoint from the token. No raw-token compare fallback |
| Scrollback is a secret store with a replay API | User runs `cat ~/.ssh/id_rsa`, `env`, or a curl with a token. Phone disconnects. Later anyone with a token sends `attach` without `lastSeq` and receives the ring. `Forget this Mac` clears the phone key and leaves the ring. xterm.js keeps its own copy; the iOS app switcher screenshots it | High given a stolen token; that is the product once stated | In-memory ring, 256 KiB, replay of the gap or the full buffer. Token required (if auth ordering is fixed) | Never says memory-only, never says wiped on exit, never says logging PTY bytes is forbidden, no clear operation, phone UI keeps the transcript after Forget and while backgrounded | Memory only. Wipe on process exit and on `latch revoke --all`. Never log payload bytes. `Forget` drops the xterm buffer. Blank the page on `visibilitychange` hidden. Document that any paired token receives up to 256 KiB of prior secrets |
| Stolen or lost phone is a silent shell | Unlocked phone opens the PWA, reconnects, `attach` replays scrollback, and the first paste writes a `LaunchAgent` and an SSH key. `Forget this Mac` was never run, and it would only edit that phone. Erase-phone does not edit `devices.json`. User sees nothing: the PTY is not a window on the Mac | High | `latch revoke <id>`, `latch devices`, Forget clears `localStorage` | Revoke is not defined to close an already-open socket, so a live thief stays in until the TCP session dies. No `--all`. No Mac-side signal outside the PTY. No statement that the first command can persist after revoke. Tokens do not expire | Revoke and `revoke --all` abort matching sockets before returning, then the token hash is gone. Notify on the Mac on pair and on attach, on a channel the PTY cannot write. Lost-phone text in the spec: erase is not revoke; after any unknown attach, treat the macOS account as compromised |
| XSS or a shared PWA host | Script on the allowed origin reads `latch-device` and opens the socket. A third-party script, a compromised npm dependency, or a leftover template route does the same. A public multi-tenant origin does it to every user | High | Token in `localStorage` so the page can send the first frame. Track D deletes unused template code | JS-readable storage is required by the first-frame design, so XSS is the shell. No CSP, no ban on extra origins, no "the daemon serves the UI" | CSP with no `unsafe-inline` and no third-party hosts. `frame-ancestors 'none'`. One origin, the MagicDNS name. Track D is a ship gate for this origin |
| Clickjack of the terminal | Malicious site iframes the PWA. The user types into what they think is the site. Keys go to the shell. Cross-origin iframe cannot read the token, but it can receive keystrokes if the frame is the focused UI | High | None | A terminal UI that can be framed is command injection | `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY` on every UI response |
| Shared PTY | Second paired device (or the thief) writes bytes into the same shell the user is typing in, runs `stty`, or injects into a command the user is entering. Both see the same scrollback | High, and it is the product | One shared session on purpose. Non-goal: multiple sessions | Easy to miss. There is no per-device isolation to "turn on" | State it: every enrolled device is a full peer of the one shell, including input injection. Revoke is the only control |
| Pairing and connect are invisible, so the user cannot revoke in time | `POST /pair` succeeds and the phone attaches. The only output is inside a PTY the user is not watching, or a line above a QR they already walked away from | High | `latch devices` shows last seen if the user remembers to look | No mandatory out-of-band signal. `last seen` is pull, not push | User-visible notification on successful pair and on each attach, generated by the daemon, not by the shell. Record source IP. Do not trust `Tailscale-User-Login` unless the peer is loopback and `tailscale serve` is the only path |
| Malicious site burns pairing or hits a fat pre-auth HTTP surface | Page on the phone learns the IP and POSTs five bad bodies, or sends a huge JSON body, or hits a route that was left in from the template server | Low for the burn (user runs `latch pair` again); High if any extra route has a bug | Pairing budget. `Origin` check on `POST /pair` and the upgrade | Route set is not closed. No body cap. `Origin` stops the browser and not a peer, so the peer can still burn five attempts (annoyance) | Only `POST /pair` and the WebSocket upgrade. Everything else 404. Pair body cap 2 KiB. No static files, no reflection |
| Local same-user malware | Reads process memory, the admin TTY, and the token at verify time. Writes its own hash into `devices.json` or just reads `~/Photos` | High impact, out of scope to block | `0600` stops other Unix users from reading hashes. It does not stop this attacker | None that this architecture can close | Do not claim the daemon resists the logged-in user. Do not put pairing material in logs, which would hand it to a weaker log scraper |
| Network observer | Watches the path | Low on Tailscale; Critical on a tunnel | Tailscale. Token not in the URL | "Or tunnel", plaintext `--host`, and `funnel` throw away the WireGuard property. First-frame auth then puts the token on that wire in the clear | Tailscale-only, TLS via `serve`, token still in the first frame |
| Sleep / `caffeinate` treated as a lock | `caffeinate -i` runs whenever the PTY is alive, and the PTY is alive for the whole daemon lifetime, so the assertion never drops. Wall-clock drift > 15 s sets `waiting`. Short sleeps and a stalled event loop look the same | Low | UI maps `waiting` to "lid closed" | `waiting` must not be documented or coded as an auth gate. Idle sleep is suppressed for the life of the daemon, which keeps the keychain unlocked longer if the display stays unlocked | Assertion only while a client is attached, if it stays at all. `waiting` is a UI hint |

## 4. MUST-FIX (blocks shipping)

These are spec edits. Paste into `docs/SPEC.md`.

**Strike the tunnel.** Replace the opening transport sentence with: the phone and the daemon talk only over Tailscale. No public relay, no `tailscale funnel`, no ngrok/cloudflared/LAN publish. A network observer on the WireGuard path is in scope only for metadata.

**Production bind.** Replace the bind paragraph with:

- Production: bind `127.0.0.1` and a high port only. The user runs `tailscale serve` (tailnet HTTPS, not funnel) so the phone's origin is `https://<node>.<tailnet>.ts.net`, proxying to that loopback port. The PWA is served from that same origin and opens `wss://` to it. `--origin` is that origin and nothing else.
- Refuse to start if asked to bind `0.0.0.0`, `::`, a LAN address, a public address, or any address outside `100.64.0.0/10` and `127.0.0.1`.
- `--allow-loopback` without `tailscale serve` is a dev escape hatch. It must print a fixed warning and must refuse a non-localhost `--origin`.
- `--host <tailscale-ipv4>` plaintext is not the phone path. If it remains for debugging, the address must match `^100\.(6[4-9]|[7-9][0-9]|1[0-1][0-9]|12[0-7])\.([0-9]{1,3})\.([0-9]{1,3})$` with octets ≤ 255, and the phone client must still refuse to use it from an HTTPS page.
- Resolve `tailscale ip -4` with `execFile`, not a shell. If the output is not exactly one CGNAT IPv4, exit. Do not fall through to `0.0.0.0`.
- The daemon runs as the console user, never root.
- `Host` must equal the MagicDNS host (serve) or the bound IP (dev). Any other `Host` is 404.
- Routes: `POST /pair` and the WebSocket upgrade only. Default 404. No directory listings, no echo of headers or bodies.

**Origin.** Replace the Origin sentence with: one allowed origin, the exact RFC 6454 serialization of `--origin` / `LATCH_ORIGIN` (scheme, host, port; no prefix, suffix, or regex). WebSocket upgrades and `POST /pair` require that exact `Origin` header. Reject missing and `null`. CORS `Access-Control-Allow-Origin` is that same string or absent, never `*`, never a reflection of a non-matching request. This check stops other websites from using the phone's browser as a client. It does not authenticate. Non-browser clients and tailnet peers will spoof it; the token and the pairing secret are what stop them.

**UI headers,** on every response that serves the phone UI: `Content-Security-Policy: default-src 'self'; connect-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` on `/pair`. No third-party script, font, or analytics. The pairing page's first script reads `#s=` once, checks it is 43 base64url characters, then `history.replaceState` to remove the hash. If `s` arrives in the query string, discard it and refuse to pair.

**Pairing.** Replace the pairing section's rules with:

- Secret: 32 bytes from `crypto.randomBytes`, encoded base64url with no padding. Code: `crypto.randomInt(0, 100_000_000)` formatted as eight decimal digits including leading zeros. Never `Math.random`, never `% 10`, never store or compare the code as a number.
- The QR payload is exactly `https://<origin>/#s=<secret>`. The code is not in the QR, the fragment, or the query.
- `latch pair` writes the QR and the code only to the controlling TTY. If stdout is not a TTY, exit without creating a secret. Never write them to the PTY, the scrollback ring, argv, the environment, or a log. When the window ends (success, 5th failure, or expiry), overwrite that TTY region.
- Do not open a window on `latch start` unless the user passed an explicit interactive flag, stdout is a TTY, and `devices.json` is valid JSON and contains zero devices. A missing file is created empty and does not imply a window. A corrupt file, a symlink, or a wrong mode: refuse to start, and do not mint a secret.
- Window: 120 seconds from display, measured with `process.hrtime.bigint()`. Wall-clock changes do not move it. Outside a window, pairing is closed.
- One in-process counter and a `consumed` flag. The critical section does not `await`. Every request that reaches the handler, including bad JSON, wrong lengths, and wrong types, increments on failure. Cap in-flight pair requests (queue of 1). The 5th failure sets `consumed` and wipes the secret before the response is written. A success sets `consumed` the same way and issues exactly one token. Parallel successes cannot each get a token.
- Compare `SHA-256(secret || 0x00 || code)` to the same digest of the expected values with `crypto.timingSafeEqual`. Always compute both sides. Do not `===` strings. One error body for bad secret, bad code, expired, burned, and no window.
- Pair body maximum 2048 bytes. Response is JSON `{"token","id"}` with `Cache-Control: no-store`. The token is 32 bytes from `crypto.randomBytes`, base64url. The id is a separate random id, not derived from the token.
- Wipe the secret and code from memory when the window ends.

**WebSocket auth.** Add:

- The first frame is the only place a token is accepted. Reject `?token=`, cookies, and `Authorization` as substitutes.
- Until that frame verifies: do not read or write the PTY, do not read scrollback, do not send `ready` or `output`. Any other first frame closes the socket.
- The 5 second deadline is from the upgrade, and bytes do not refresh it.
- At most 8 unauthenticated sockets. Frame cap stays 64 KiB. Reject non-text frames.
- Verify by SHA-256 of the raw 32 token bytes, `timingSafeEqual` against the stored digest. No fallback compare of the raw token. Constant-time walk of the device list.
- On success, send `ready`. Input rate limit: 32 frames/s and 256 KiB/s per socket, then close.
- Never log frame bodies, `/pair` bodies, or `/pair` responses. Error `msg` is a fixed string from a fixed code.

**devices.json.** Add: directory `0700`, file `0600`, both created with those modes (not chmod after), `O_NOFOLLOW`, `O_EXCL` for the temp file, temp file in the same directory, `fsync`, rename. Store hex SHA-256 of the raw token bytes, the random id, created, last seen, and label. Nothing else. Corrupt, symlink, or unexpected raw-token field: exit, do not open pairing.

**Revoke and loss.** Add:

- `latch revoke <id>` and `latch revoke --all` delete the hash and, before returning, close every socket authenticated as that device (or all devices).
- `Forget this Mac` only deletes `latch-device` and the xterm buffer on that phone. It does not revoke. The UI says so.
- On successful pair, and on each attach, the daemon notifies the logged-in macOS user on a channel the PTY does not control, and prints a line to the admin TTY if there is one. Include device id and peer IP. Do not include the token.
- Lost phone: the user runs `latch revoke --all` on the Mac, removes the phone from the tailnet, and treats the macOS account as compromised if an attach happened after the loss (check `LaunchAgents`, `authorized_keys`, shell rc). Erasing the phone does not revoke the token. The first shell command can persist; revoke does not undo it.
- There is no token expiry in this round. That is accepted only because revoke kills live sockets and pair/attach is visible.

**Scrollback.** Add: the ring is process memory only. It is wiped on exit and on `latch revoke --all`. PTY bytes are never logged. `attach` without `lastSeq` replays the ring to any authenticated socket; that includes secrets. Document it.

**PTY input.** Unauthenticated bytes are never written. `cols` and `rows` are integers in `1..500`. `lastSeq` is an integer in `0..2^53-1`.

**Demo.** `?demo=1` uses the fake shell only and must not open a socket.

## 5. SHOULD-FIX

- Expire tokens (a default of 30 days is enough) and show the expiry in `latch devices`. Re-pair is an explicit `latch pair`.
- Append-only audit log of pair, attach, detach, revoke: time, device id, peer IP. No secrets and no PTY bytes. The shell the product grants can delete this file; it is a notice, not a tamper-proof trail.
- Tailscale ACL so only the user's phone tag can reach the serve port. This shrinks "other device on the tailnet". It does nothing for a stolen phone that is still tagged.
- If, and only if, the daemon is reachable solely via loopback from `tailscale serve`, record the serve identity header as the device label. Ignore that header when the peer is not loopback; clients can spoof it.
- Hold `caffeinate -i` only while a client is attached. `state:"waiting"` stays a UI hint.
- Spawn the login shell with a minimal environment. Do not put the secret, the code, or the token in the daemon environment either way. The user's own shell rc will still load their agents; that is the product.
- Disable xterm OSC 52 clipboard write, or prompt before the phone clipboard changes.
- Pairing code field: `autocomplete=off`, `autocorrect=off`, `inputmode=numeric`. Cloud keyboards can still learn an 8-digit code; the secret must not be typed.
- Phone client refuses `ws://` whenever `location.protocol` is `https:`, except `127.0.0.1` / `localhost` for dev.
- Single-instance lock (`flock` on `LATCH_HOME`) so two daemons cannot both pair or tear the JSON file.
- Cap xterm.js scrollback to something close to the daemon ring so the phone is not a second, larger secret store.
- Reject `permessage-deflate` or cap decompressed size.
- `latch devices` output is safe to photograph: ids and last seen, never hashes that you might later be tempted to accept as credentials.

## 6. Accepted risks

- **Same-user local malware owns the account.** The daemon cannot stop ptrace, TTY scrape, or reading the home directory. `0600` is for other Unix users and for accidental world-readable backups.
- **Anyone who can see the Mac screen during the pairing window and can reach the port gets a permanent shell.** Splitting QR and code stops a leaked QR payload, not a photo of the TTY. Two minutes is long enough to type six digits after an 8-digit code if both are known; the cap is irrelevant once they are known.
- **A paired device is the user.** Shared PTY, shared scrollback, no command filter, no per-command Mac prompt. A reconnect while the user is away is the product. A confirm-on-every-attach prompt would cancel the product; it is not required.
- **After the first unauthorized command, `latch revoke` is too late to get the account back.** Persistence is outside Latch. The spec text in section 4 is the mitigation.
- **A locked phone with a passcode keeps `localStorage` behind device encryption. An unlocked phone does not.** Backups of website data are equivalent to the unlocked phone if the backup is readable.
- **Tailscale path observers see metadata, not the token and not keystrokes**, once the tunnel/funnel hole is closed.
- **A tailnet peer can spend the five pairing attempts and force a new `latch pair`.** That is a nuisance. It is not a shell.
- **`waiting` and lid-close do not lock the shell.**
- **SHA-256 of a 32-byte random token, unsalted, is enough.** Do not replace it with the raw token "for debugging".
- **The 8-digit code at five global attempts is enough against guessing** (`5×10^-8` per window if the secret is already known). It is not enough if the counter is per connection, per IP, or reset by a restart that keeps the same secret. Restarts must drop the secret.
- **JavaScript-readable token storage.** The first-frame design requires it. CSP and a single trusted origin are the compensating controls. HttpOnly cookies cannot be copied into the auth frame by the page, and adding a cookie later reopens cross-site WebSocket hijacking.

## 7. Attack-test checklist

Builder tests and the final review both fail the change if any line here is missing or red. Tests use `LATCH_HOME` in a temp directory and never `~/.latch`.

**Transport.**

- From an `https:` page, constructing the client with a `ws://100.x` or `ws://10.x` URL throws, and no socket is opened. `wss://<the page host>/` is the only phone path the client will use.
- Daemon exits before `listen` on `--host 0.0.0.0`, `--host ::`, `--host 192.168.1.5`, `--host 1.2.3.4`, and on a fake `tailscale ip -4` that prints two lines, an IPv6, or `0.0.0.0`.
- Default config binds `127.0.0.1` only. A review note must show the `tailscale serve` command and must show that `funnel` is not used.
- Phone client and daemon origin string are the same `https://*.ts.net` origin, compared as exact serialization.

**Origin, Host, routes.**

- WebSocket and `POST /pair` succeed only when `Origin` is exactly the configured origin.
- Reject: missing `Origin`, `null`, the origin plus a trailing dot, a different port, `http` instead of `https`, a superstring (`https://good.example.evil`), a substring, and a suffix.
- A test client that is not a browser and sets the allowed `Origin` gets past the origin check and is still rejected without a token. That test is named so nobody "fixes" it by deleting it.
- `Host: evil.example` with the allowed `Origin` is rejected. DNS-rebinding fixture: TCP to the daemon with `Host` and `Origin` of the attacker name, for both upgrade and `POST /pair`, gets nothing and writes nothing to the PTY.
- `GET /`, `POST /pair/extra`, `PUT /pair`, and a path traversal return 404 and do not read `LATCH_HOME` or the home directory.
- Pair response and UI responses include `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `frame-ancestors 'none'`. CSP has no `unsafe-inline` and no third-party host. An iframe test from another origin cannot focus the terminal.
- `?demo=1` never calls `WebSocket`.

**Pairing budget.**

- Code generator: 10^5 samples, each matches `/^\d{8}$/`, and `00000000` is a possible output of the formatter (unit-test the pad, not luck). A chi-square smoke test on `crypto.randomInt` buckets stays sane. `Math.random` does not appear in `daemon/`.
- A code of `00000123` submitted as JSON string succeeds against that code. The same value submitted as a JSON number fails and consumes one attempt.
- Wrong secret, wrong code, bad JSON, empty body, overlong body, and wrong types each consume one attempt. The 5th failure burns. The correct pair after the burn fails. The correct pair after 120 s of monotonic time fails.
- Moving the test clock's wall time backward does not keep the window open. Advancing the monotonic deadline does close it.
- Twenty parallel wrong guesses result in a burn and at most five comparisons that reach `timingSafeEqual`. Twenty parallel correct guesses result in exactly one token and one device row.
- Error body bytes are identical for wrong secret, wrong code, no window, and burned.
- Secret and code are absent from the PTY master output, from argv of the child, and from the environment of the shell. With stdout piped, `latch pair` exits non-zero and creates no secret file and no secret in the pipe buffer.
- QR payload parses as a URL whose query is empty, whose fragment is only `s=<43 base64url chars>`, and whose decoded secret is 32 bytes. The code is not a substring of the QR payload.
- A second `POST /pair` with the same body after success fails and does not add a second device.
- Corrupt `devices.json` on start: process exits, no new QR, no listen. Valid empty file on a non-TTY start: listen, no secret printed.

**Token and sockets.**

- Upgrade followed by `{"t":"attach"}` or `{"t":"input","data":"..."}` writes zero bytes to the PTY and returns zero scrollback bytes. The socket is closed.
- Auth frame after 5 s is rejected even if the client dribbled bytes during the wait.
- A 9th unauthenticated socket is refused while 8 are held.
- Token in the query string does not authenticate.
- Flipping one bit of the token, or sending the stored hash as if it were the token, fails.
- `devices.json` mode is `0600`, directory `0700`, contents include the hex hash and not the raw token or the code or the secret. Replacing the path with a symlink is refused.
- A frame larger than 64 KiB and a binary frame close the socket and do not reach the PTY.
- `resize` with `cols: 0`, `-1`, `99999`, and `"40"` is rejected or clamped, and does not throw.
- Logger spy: a successful pair and a session of input produce no log line containing the secret, the code, the token, or the PTY payload.

**Revoke, loss, scrollback.**

- Authenticated socket is open and receiving output. `latch revoke <id>` causes that socket to close within 1 s and further frames to fail. The same token cannot upgrade again. `latch revoke --all` closes every device.
- After revoke of the last device, a new `attach` does not receive the pre-revoke ring.
- Forget-path unit test only deletes the local key. A daemon-side test proves the token still works until `latch revoke`. (The UI test checks the copy that says Forget is not revoke.)
- Scrollback test: write a canary secret to the PTY, reconnect with `attach`, canary arrives for a valid token and does not arrive for an invalid one. After process stop, `LATCH_HOME` contains no file whose bytes include the canary.
- Notification or admin-TTY hook is invoked on pair success and on attach, with a fake notifier in tests, and the arguments do not contain the token or the secret.

**Browser pass (review, not only unit tests).**

- On the phone, or a WebKit build that enforces mixed content: the HTTPS MagicDNS page connects with `wss` and a command round-trips. The same page pointed at `ws://<tailscale-ip>` fails and the UI shows a hard error.
- A fixture page on another origin cannot upgrade and cannot `fetch` `/pair` (browser blocks or daemon rejects). It also cannot iframe the terminal.
- After a successful scan, the address bar and `location.hash` do not contain the secret.
- Backgrounding the PWA blanks the terminal; foregrounding after `Forget` shows no previous output and has no `latch-device` key.

**Review questions (a human marks these, tests do not cover them).**

- Is the PWA origin a single MagicDNS name served by this daemon, rather than a shared public host?
- Does any dependency in the phone bundle phone home, and is Track D actually deleted so template auth and multiplayer are not on this origin?
- Is the lost-phone paragraph present in the user-facing README, including "erase is not revoke" and "check LaunchAgents and authorized_keys"?
- Does anything in `daemon/` log the parsed WebSocket object?
- Is `crypto.timingSafeEqual` the only compare on the pairing digest and the token digest?

## Addendum (overseer): accepted risk, paired device = full user shell
Verified in the final review: a shell served over Latch can read the startup environment of any same-user process on macOS (for example `ps -wwE -p <pid>`), including the daemon's parent chain and the user's other processes. The PTY environment allow-list (daemon/src/pty.ts) prevents *incidental* inheritance of exported secrets, but it cannot stop deliberate access: **a paired phone has the same access as the user sitting at the Mac's own terminal.** Treat pairing as granting that. Mitigations are operational: pair only phones you control, keep the phone locked, `latch revoke --all` on loss, and do not start the daemon from a shell that has secrets exported.

## Addendum: v2 accepted risks (from design review)
- A paired phone is the user on every native shell and imported tmux session; import types into panes that may have other clients (including password prompts); revoke does not unwind that or kill setsid orphans.
- tmux hooks run as the user; the post-attach name check only cuts the silent retarget at import.
- `revoke --all` leaves Latch's tmux clients and native shells running; rings are wiped; the next token attaches to an empty screen until the shell prints again.
- Same-user malware can ptrace the daemon or reach control.sock; out of scope. A paired shell can read and replace `~/.latch/devices.json` and unlink `control.sock`. Revoke cannot contain that.
- A fake `tailscale` earlier on PATH can lie about serve status; the daemon still binds only 127.0.0.1. Latch only runs read-only `status --json` and `serve status --json`. Sockets stay open until a 30-second check fails. A truthy `AllowFunnel` in the serve JSON is Funnel.
- osascript success under Focus/DND is not proof the user saw the banner. When a startup TTY exists, only that TTY write is the gate. With no TTY, the banner is the gate. Session-attach for the same device, session, notice, and peer is suppressed for 60 seconds with no TTY line and no banner; hello on a new socket is not.

## Addendum: unpair and store sync
- `revoke <id>` and `revoke --all` still terminate matching sockets when the control socket answers.
- The daemon rereads `devices.json` every 2 seconds and drops sockets of ids that are gone, including a disk revoke after `control.sock` was unlinked. An unreadable store drops every authenticated socket.
- `authenticate` re-reads before writing `lastSeen`, so a revoke between those reads is not written back.
- The phone **Unpair this phone** control sends `{t:"unpair"}`. That revokes the device, replies `{t:"unpaired"}`, and terminates every socket of that device. Forget this Mac still only deletes `latch-device` on that phone.
- Input over the 32 frames / 256 KiB per second cap is dropped; the socket stays open. Hello has its own budget (20 / 10 s). An unknown token is `{t:"error",code:"revoked"}`; other 1008 closes reconnect.

## Addendum: latch connect

New capabilities and the risks accepted with them.

- Latch now changes Tailscale (`up`, `down`, adding and removing one Serve entry) and never Funnel. A paired shell or another process running as the user can ask a running connection to drop, which can turn Tailscale off and cut remote access. It could already do that by running `tailscale down`.
- Whether Latch owns Tailscale reflects only who turned it on. Something that started relying on it later loses it on drop.
- A hand-made Serve entry identical to Latch's is removed on drop.
- After SIGKILL, a crash or power loss, the Serve entry remains. Until `latch connect` or `latch stop` runs, another local process that binds the same port is published to the tailnet.
- `state.json` can be edited by the user's processes. It only triggers removal of an exactly matching entry, `tailscale down`, or releasing sleep.
- Keep mode extends the time a paired phone can reach the Mac, until someone drops it. `revoke` does not end keep mode.
- Closed-lid mode runs a constant shell script as root. It executes only absolute system binaries and reads one user-writable path for existence, which can only restore sleep. Power loss can leave sleep disabled. The user's other changes to that setting during the session are overwritten with 0.
- A phone's drop is not blocked when the notification fails, and it ends every session.
- A failed Serve check still closes phone sockets and wipes scrollback, including during keep mode.
- The macOS password for closed-lid mode is typed at the Mac. A paired phone already has a shell and could attempt `sudo` itself.

## Addendum: showing files on the phone

New capability: `latch open <file>` sends one file from the Mac to one paired phone. It changes two earlier rules. There is now a third route, `POST /file/<id>`, and that route (only) accepts the token in an `Authorization` header; the WebSocket still accepts it only in the first frame.

| Threat | Attack path | Control | What remains |
| --- | --- | --- | --- |
| Terminal output asks for a file | A log line, a remote host or a `cat`-ed file prints a crafted escape sequence | No escape sequence exists. The only trigger is the `0600` control socket | A program you actually run as yourself can send files |
| Reading outside the intended files | `..`, symlinks, a path swapped after the check, a FIFO or device | Real path must be a regular file inside the home folder; opened with `O_NOFOLLOW`, rechecked, and served from that descriptor; 25 MB cap | Hard links inside home; in-place edits during the window |
| Someone else downloads it | Tailnet peer, another website, another paired phone, a replayed or leaked ID | Exact `Host` and `Origin`, token of the chosen device, random 32-byte ID, single use, two minutes, no token or ID in a query string | The chosen phone, or anyone holding it unlocked |
| Hostile file runs script on the app origin | HTML or SVG executes; PDF.js or image decoder bug | Response is a sandboxed attachment; HTML and SVG are shown as text; images via `<img>`; PDFs drawn to canvas, no `eval`, no WebAssembly | A script-execution bug in pdf.js or the browser is a shell, because the token is in `localStorage` |
| Silent exfiltration to the phone | Malware pushes secrets to a connected phone | A Mac notification is required before the phone learns of the file | The paired phone already has a shell; same-user malware needs no Latch to read files |
| Resource exhaustion | Many `latch open` calls | At most 8 open links; each closes after two minutes | A local program can replace what the phone is showing |

## Addendum: settings and quieter notifications

This replaces the earlier rule that every attach raises a notification.

- Banners for repeated attaches were noisy enough to be ignored. The default is now `quiet`: pairing, a phone connecting after 30 silent minutes, a file sent, keep awake, disconnect and unpair. A startup terminal still logs every event, and its write is still required.
- Accepted: a thief of an unlocked phone used within the last 30 minutes raises no banner by connecting. `latch settings notifications all` restores the earlier behaviour.
- The file link time can be raised to a week or `unlimited`. Links stay single use and bound to one device, are held in memory, and end with revoke, unpair, a withdrawn Serve path or shutdown. Accepted: a longer window for whoever holds that phone.

## Addendum: scanning the QR inside the app

An iPhone home screen app has storage of its own and cannot receive the Camera app's link, so the app can read the pairing QR with `getUserMedia`. Pairing itself is unchanged: the same secret, code, two-minute window and Mac notification.

| Threat | Attack path | Control | What remains |
| --- | --- | --- | --- |
| A hostile QR code | Points the app at another host or injects script | Only an exact `<this origin>/#s=<43 characters>` link is accepted; the text is never opened, rendered or sent anywhere else | None known; a bug in the `jsqr` decoder would run on the app origin |
| Camera left on | The app keeps capturing | Starts only on a tap; stops on a match, on leaving the screen and when the app is hidden; frames stay in memory | The browser's camera permission stays granted to the app origin, so a script bug there could use it |

## Addendum: six-digit code and the connect menu

This replaces every earlier mention of an eight-digit code. The code is now six digits (`crypto.randomInt(0, 1_000_000)`, shown as `123-456`).

- The code only matters to someone who already holds the 256-bit secret from the QR. For them, five attempts against 10^6 values is a 5 in 10^6 chance per two-minute window, up from 5 in 10^8. Accepted for a code that is easier to read and type. The five-attempt cap, window length, single use and notification are unchanged.
- `latch connect` reads single keys. `p` shows the QR on the same admin terminal, under the same checks as `latch pair`; any key closes the window and erases it. A paired phone cannot press these keys: its shells are separate terminals.

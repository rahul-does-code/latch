# Latch daemon

The Mac side of Latch. To use Latch, follow the [main README](../README.md): `./install.sh`, then `latch connect`.

## From source

```sh
npm install
npm run typecheck
npm test
npx tsx src/cli.ts help
npm run build        # needs the phone app built first: npm run build in the repository root
```

If tests fail with `posix_spawnp failed`, npm skipped node-pty's install script. Latch repairs this itself when it runs; for a direct fix: `chmod +x node_modules/node-pty/prebuilds/darwin-*/spawn-helper`.

## Layout

| File | Role |
| --- | --- |
| `src/cli.ts`, `src/commands.ts` | Command line |
| `src/connect.ts`, `src/stop.ts`, `src/state.ts` | What `latch connect` changes, and undoing it |
| `src/tailscale.ts`, `src/serve.ts` | Tailscale commands and Serve checks |
| `src/power.ts`, `src/menu.ts` | Closed-lid mode and the stop menu |
| `src/server.ts`, `src/session-manager.ts` | Web server, sessions |
| `src/pairing*.ts`, `src/admin-tty.ts` | Pairing and the terminal rules |
| `src/doctor.ts` | `latch doctor` |
| `src/file-offers.ts`, `src/shell-hook.ts` | `latch open` checks, one-time links, the `open` hook |
| `src/settings.ts`, `src/notify.ts` | `latch settings`, Mac notifications |

Tests never change the real Tailscale, sleep settings or `~/.latch`: they use `LATCH_HOME` and injected stand-ins (`test/fake-tailscale.ts`, `test/harness.ts`).

Rules that must hold are in [docs/SPEC.md](../docs/SPEC.md) and [SECURITY.md](../SECURITY.md).

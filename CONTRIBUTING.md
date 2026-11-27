# Contributing

Install dependencies in the repository root and in `daemon/`:

```sh
npm install
npm install --prefix daemon
```

Before submitting a change, run:

```sh
./scripts/check.sh
```

For changes to packaging or installation, also run `./scripts/smoke-package.sh`.

- Add a test for any behavior you change.
- Tests must not change the real Tailscale, sleep settings or `~/.latch`.
- A change to what Latch does on the Mac, or to its security rules, needs matching updates to `README.md`, `SECURITY.md` and `docs/SPEC.md`.

Please report security issues using the process in [SECURITY.md](SECURITY.md).

# First-Run Wallet-Style Key Verification

**Status:** implemented on branch `feature/first-run-key-verification`
**Date:** 2026-06-26

## Goal

A fresh OpenAlter install requires the operator to save **two secrets**, and the
old flow surfaced them confusingly (master key hand-generated with `openssl`;
API token fished out of container logs) with no confirmation either was saved.

Replace that with one guided host-side command, `pnpm run setup:keys`, that:

1. Generates **both** secrets a Docker install needs.
2. Displays both and instructs the operator to copy/save them.
3. Requires the operator to **re-enter both** to verify — crypto-wallet style.
4. On mismatch: clear error naming which key failed, retry, **no regeneration**,
   `show` to redisplay.
5. Does not finish until verification succeeds.
6. Persists each secret where the container already reads it (no storage rewrite).

## Why host-side (Docker-only)

OpenAlter is deployed Docker-only; the local `pnpm start` path exists for
testing. The container runs detached (`docker compose up -d`), so an in-process
prompt inside `main.ts` can never reach an interactive TTY. The verification
must therefore run on the **host, before `docker:start`**.

How the container consumes each secret (unchanged):

- **MASTER_KEY** — `docker-compose.yml` uses `${MASTER_KEY:-changeme}`, which
  Docker Compose interpolates from the shell env **or an auto-loaded `.env`** in
  the project dir (`.env` is gitignored).
- **API token** — `./config` is mounted read-write into the container; a token
  in `config/operator.yaml` `server.api_token` is read on boot, and
  `src/main.ts`'s `if (!operatorConfig.server.api_token)` guard then skips its
  own auto-generation.

## What was built

| File | Role |
|---|---|
| `src/credentials/first_run_setup.ts` | Pure, dependency-injected display→save→verify loop (`runFirstRunKeySetup`). Generates each key once; never regenerates on mismatch; `show` redisplays. |
| `scripts/setup_keys.ts` | Host CLI (`setup:keys`, `setup:status`). Safety guard → scaffold → wizard → persist token + `.env` → re-read & verify. Exports pure `upsertEnvVar` / `readEnvVar` / `envDefines` / `evaluateSetup` helpers. |
| `src/credentials/master_key_provider.ts` | Added `masterKeyEnvProblem()` (key policy) + `keyFingerprint()`; the env path now **rejects** an empty/`changeme` `MASTER_KEY` instead of using it. |
| `src/main.ts` | Startup **hard-fail** on a present-but-unusable `MASTER_KEY` (before unlock); logs the key **source** (env vs keychain) + fingerprint. |
| `docker-compose.yml` | `MASTER_KEY` is now a **mandatory** Compose variable (`${MASTER_KEY:?…}`) — no silent `changeme` default. |
| `package.json` | `setup:keys` + `setup:status` scripts; `setup` / `setup:docker` hints point at them. |
| `README.md` / `operator.yaml.example` / `docs/security/trust-boundaries.md` | Docs aligned with `setup:keys` + `.env` + the hard-fail behavior. |
| `test/credentials/*.test.ts` | Unit tests for the wizard, the `.env`/status helpers, and the provider's env rejection. |

Reused, not rewritten: `ensureConfigScaffold` (`src/config/scaffold.ts`) and
`ConfigManager.update` (`src/config/manager.ts`, the same write path `main.ts`
uses for the token). `crypto.ts` and the config schema are untouched.

## Flow

`pnpm run setup:keys`:

1. **Safety guard** — refuse (exit 1) unless `--force` when the install already
   looks set up: `config/credentials.enc` exists, OR `operator.yaml` has a
   non-empty `api_token`, OR `.env` already defines `MASTER_KEY`. Prevents
   silently orphaning an encrypted credential store.
2. `ensureConfigScaffold(configDir)` so `operator.yaml` exists.
3. `runFirstRunKeySetup(...)` — display both keys, "press ENTER when saved",
   then require full re-entry of both. Loops on mismatch; `show` redisplays.
4. Persist API token via `ConfigManager.update("operator", …)`.
5. Persist MASTER_KEY via `upsertEnvVar` into `.env`, `chmod 600`.
6. Print next steps (`setup:docker` → `build` → `build:scraper` → `docker:start`).

Flags: `--force`, `--status`, `--config-dir <path>` (default `./config`),
`--env-path <path>` (default `./.env`), `--help`.

## Robustness hardening — "no doubt when setup occurs"

The original design could still run *half-configured* without a signal:
`docker-compose.yml` defaulted `MASTER_KEY` to the literal `changeme`, so a
skipped `setup:keys` booted behind an insecure key and silently encrypted
`credentials.enc` under it. These changes close that:

1. **No silent default (Compose layer).** `MASTER_KEY=${MASTER_KEY:?…}` — Docker
   refuses to start without a real key, naming `setup:keys` in the error.
2. **App fail-fast (defense in depth).** `masterKeyEnvProblem()` classifies the
   env value; `main.ts` exits non-zero on empty/`changeme` *before* unlock, and
   the provider's env path throws on the same. An *unset* `MASTER_KEY` is still
   fine — that's the local keychain path.
3. **`setup:keys` self-verifies.** After writing, it re-reads `operator.yaml` +
   `.env` and confirms both equal what it generated; mismatch → exit 1, no false
   "done". Prints fingerprints (first4…last4) so the operator can correlate.
4. **`setup:status` doctor.** Reads-only check (token set? key set & not
   placeholder? `.env` present?) → `READY`/`NOT READY`, exit 0/1.
5. **Startup key-source log.** `main.ts` logs `source=env(.env)|keychain` +
   fingerprint, so container logs leave no doubt which key is in use.

Net effect: setup is binary — either it completed (verified, and Docker boots)
or the system stops and tells you, with `setup:status` available to confirm.

## Assumptions

- **A1** "Both keys" = API token + MASTER_KEY.
- **A2** The wizard supersedes the manual `openssl`/`export` step; MASTER_KEY now
  lives in `.env`. `.master-key` remains a valid manual/testing alternative but
  is not written by the wizard.
- **A3** Re-entered input is echoed (not masked) — the keys were just shown.
- **A4** Guard refuses re-runs on an existing install unless `--force`.
- **A5** `integrity.json` regeneration (`pnpm run integrity:generate`) is left to
  the operator; it rewrites a committed manifest.

## Risks

- `integrity.json` goes stale after adding files. A new compiled file not in the
  manifest is classified `warning` (not `critical`) by `checkSourceIntegrity`
  (`src/core/integrity.ts`), so startup logs a warning and continues —
  `docker:start` is **not** blocked. Regenerate with `pnpm run integrity:generate`
  (after `pnpm run build`) to clear the warning. Tests do not hit this.
- `--force` on a real install regenerates MASTER_KEY and orphans
  `credentials.enc` (re-pair everything) — guard + warning mitigate.
- A shell `MASTER_KEY` overrides `.env` in Compose (expected precedence).

## Verification (performed)

- Unit: `test/credentials/first_run_setup.test.ts` (14 cases) green; full backend
  suite `vitest run` green (143 files / 1876 tests). `tsc --noEmit` clean
  (incl. standalone check of `scripts/setup_keys.ts`).
- Manual E2E on a throwaway config dir: happy path writes the token to
  `operator.yaml` and `MASTER_KEY` to `.env` (mode 600), exit 0; `--help` and the
  safety guard (existing `credentials.enc`, existing token, existing `.env`
  MASTER_KEY) all behave correctly.

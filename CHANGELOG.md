# Changelog

All notable changes to this project are documented here.

The project uses a simple `major.minor.patch` scheme. Breaking changes
are called out explicitly under a **Breaking** subsection.

## v0.4.1 — Public release prep: Apache-2.0, OpenAlter rebrand (2026-04-24)

### Breaking

- **License change.** Project relicensed from AGPL-3.0 to Apache License 2.0.
  The new `LICENSE` file is the canonical text. All source files carry
  `SPDX-License-Identifier: Apache-2.0` headers via the FSFE `reuse` tool.
  Existing forks under AGPL-3.0 must comply with that license's terms; new
  contributions are inbound under the Apache-2.0 + CLA model.
- **Project name.** Canonical brand is now **OpenAlter** (one word).
  Previous "Open Alter" (two words) usage is removed across docs, code,
  config, and identifiers. The repository moves to
  `https://github.com/OpenAlter/OpenAlter`.
- **Contribution flow.** All contributors must sign an Individual CLA
  ([ICLA.md](ICLA.md)) or, for company contributions, a Corporate CLA
  ([CCLA.md](CCLA.md)). Every commit requires a DCO `Signed-off-by`
  trailer (`git commit -s`). The legacy single `CLA.md` is removed.

### Added

- **Apache 2.0 LICENSE** at repository root.
- **NOTICE** with project copyright, trademark notice, and third-party
  attribution scaffolding (Apache 2.0 §4(d)).
- **ICLA.md / CCLA.md** — Individual and Corporate Contributor License
  Agreements (DRAFT, pending CZ legal review).
- **TRADEMARK.md** — trademark policy (CC BY 4.0).
- **REUSE.toml** — DEP5/SPDX configuration; `reuse lint` is part of the
  release verification flow.
- **SPDX headers** on all source files (~358 files): `// SPDX-License-Identifier: Apache-2.0`
  and `// SPDX-FileCopyrightText: 2026 The OpenAlter Authors`.
- **Package metadata.** `package.json` (root, scraper, dashboard) now
  declares `"license": "Apache-2.0"`, `homepage`, and `repository` URLs.

### Removed

- `CLA.md` (replaced by ICLA + CCLA).
- All "Open Alter" (two-word) brand usage in tracked files.
- Pre-rename upgrade-from-Antigravity section in README — public users
  have no such history to migrate from.

## v0.3.0 — Onboarding wizard, media pipeline, filters editor (2026-04-22)

### Added

- **Setup wizard:** 6-step onboarding flow that seeds `operator.yaml` and
  `filters.yaml` from archetype templates, with a redesigned Review step
  featuring per-section preview cards. First-time dashboard visits
  redirect to `/onboarding`.
- **Media pipeline:** ingest and storage for image/video attachments from
  scraped content.
- **L3 dry-run mode:** preview RAG analysis output without writing to the
  feedback sink.
- **Filters dashboard page:** edit `filters.yaml` from the UI via a
  chip-based input component.
- **Credential encryption lifecycle** with an OS-keychain-backed master
  key provider (macOS Keychain, Windows Credential Manager, libsecret).
- **Live scraper with mid-session IPC** for proxy credential delivery.

### Changed

- Database schema version bumped to 22 (adds `onboarding_seeds` table).
- `operator.yaml` gains `onboarding` and `identity.self_description`
  sections.

### Security

- AES-256-GCM credential storage at rest.
- Platform-aware keychain integration as the default master-key source.
- HTTP rate limiting on all API routes.

## v0.2.0 — Renamed to Open Alter (2026-04-21)

The project's two concurrent brand names — **Antigravity** (public) and
**AI Shell** (internal/technical) — have been unified under a single
name: **Open Alter**.

Display form is `Open Alter` (two words). Slug form is `openalter` (one
word, lowercase) everywhere it appears in an identifier — package
names, URLs, env vars, Docker objects, keychain service, DB filename,
localStorage keys. Do not use `OpenAlter`, `open-alter`, or `Open-Alter`
in new code or docs.

### Breaking

The rename is a clean break with no automatic migration. On first start
after upgrading, each of the following changes needs a one-time action
on the dev machine. None affect production users (there is none yet —
this is pre-launch).

1. **Docker volume: `antigravity_data` → `openalter_data`.** The old
   volume is orphaned on rename; data inside is not preserved. Remove
   the old volume manually: `docker volume rm antigravity_data`.

2. **SQLite database: `data/shell.db` → `data/openalter.db`.** The old
   file (plus its WAL sidecars) is orphaned on rename; data inside is
   not preserved. Remove all three files with a glob:
   `rm -f data/shell.db*` (this covers `shell.db`, `shell.db-wal`, and
   `shell.db-shm`).

3. **Keychain service: `ai-shell` → `openalter`.** The encrypted
   credential store key is re-derived under the new service name on
   first run. Any existing dev keychain entries under `ai-shell` become
   dead weight. Clean up manually:
   - macOS: `security delete-generic-password -s ai-shell`
   - Windows: remove the `ai-shell` entry from Credential Manager.
   - Linux (libsecret): `secret-tool clear service ai-shell`.

4. **Env vars: `SHELL_SCRAPER_IMAGE` / `SHELL_LOGIN_NETWORK` →
   `OPENALTER_SCRAPER_IMAGE` / `OPENALTER_LOGIN_NETWORK`.** The old
   names are not read anymore. If your shell exports the old names,
   rename them. The Docker networks themselves also renamed:
   `shell-login-net` → `openalter-login-net` and
   `shell-scraper-net` → `openalter-scraper-net`. These networks are
   declared `external: true` in `docker-compose.scraper.yml`, so create
   them with the new names:
   ```
   docker network rm shell-login-net shell-scraper-net 2>/dev/null || true
   docker network create --driver bridge --internal=false openalter-login-net
   docker network create --driver bridge --internal=false openalter-scraper-net
   ```

5. **URL scheme: `antigravity://` → `openalter://`.** Only the new
   scheme is registered. No dual-scheme fallback.

6. **Dashboard localStorage key: `shell_api_token` → `openalter_api_token`.**
   Existing dashboard sessions will be logged out once. Paste the API
   token again on first load.

7. **Zod defaults will NOT overwrite set values.** If your
   `config/operator.yaml` explicitly sets `storage.db_path` or
   `docker.scraper_image` / `docker.container_name_prefix` to the old
   values (`data/shell.db`, `shell-scraper:latest`, `shell-scraper`),
   the app will keep using those old values and fail to start. Edit
   your config by hand.

### Changed

- Public brand in README, docs, headers, and CLI banners: **Open Alter**.
- npm package name: `openalter` (was `ai-shell`).
- Docker Compose service/container/volume names: `openalter`,
  `openalter-ollama`, `openalter_data`.
- External scraper image: `openalter-scraper:latest` (first build under
  the new name — no prior image existed to rename).
- Master-key-derivation salt constant updated; master key is re-derived
  on first run.
- `data/openalter.db` is created fresh on first run.
- Tailscale ACL tag name in `docs/mobile.md`: `tag:openalter-server`.

### Not changed

- Git history and commit log remain untouched — no force-push,
  no rewrite. The old names are preserved in prior commits.
- Internal "Shell N Module M" development-phase naming is untouched;
  it refers to sprint/phase milestones, not the old brand.
- The repo directory name on disk (`/Shell`) is unchanged on local
  dev machines — rename it at your discretion.

### External / out-of-repo follow-ups

These live outside this repo and are the maintainer's responsibility:

- Rename the GitHub repository to `OpenAlter/OpenAlter`.
- Update the mobile companion-app repo to register `openalter://`.
- File trademark clearance for "OpenAlter" before public launch.

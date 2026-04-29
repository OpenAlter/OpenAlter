# OpenAlter

> **The operating system for your digital sovereignty.**
> Every platform has a model of you. None of them is yours. Until now.

OpenAlter is an on-premise AI system that filters what comes in,
builds your digital twin from what you consume and decide, and controls
what goes out. Your data stays on your hardware. Your AI stays under
your control.

**Status:** Early community release (v0.4.1). Not yet production-ready.
Breaking changes are expected. Use for evaluation, self-hosting
experiments, and community contribution — not yet for mission-critical
deployments.

---

## Why OpenAlter?

- **Platform algorithms optimize for engagement, not for you.** OpenAlter
  flips the model: the system you run is accountable to you, not to an
  advertiser.
- **Local-first, not cloud-first.** Your data never leaves your machine
  unless you explicitly choose to send it somewhere.
- **Open, inspectable, forkable.** The whole system is Apache 2.0
  licensed. No black boxes in the critical path.

Read more on the project website: <https://openalter.md>

---

## Architecture at a glance

A closed feedback loop in three layers:

| Layer | Role |
|---|---|
| **Input Filter** | Strips noise from incoming feeds, weighted by your personal Trust Graph |
| **Core** | Event-sourced memory + knowledge graph; builds your digital twin; runs locally |
| **Output Filter** | PII detection, behavioral fingerprint minimization, ethical boundary enforcement |

The **Trust Graph** is the system's learning substrate — every source
earns trust over time, gained gradually, lost quickly. After months of
use, it represents thousands of calibrated evaluations unique to you.

---

## What it does (today)

OpenAlter v0.4.1 scrapes your Twitter feed and filters every post
through a three-layer AI pipeline (L1 keyword filter → L2 category
classifier → L3 relevance scorer) using local Ollama models. Only posts
that match your interests appear in the Dashboard. Optionally, it can
draft reply comments for your manual approval — nothing is ever sent
automatically.

## Requirements

- **Node.js 20+**
- **[Ollama](https://ollama.com)** with at least three models pulled:
  ```
  ollama pull llama3.2:3b     # L2 categorization (fast)
  ollama pull llama3.1:8b     # L3 relevance scoring (quality)
  ollama pull nomic-embed-text # Embeddings for dedup + RAG
  ```
- **Docker** (optional — required for live Twitter scraping)
- **Docker networks** (Docker Compose only). `pnpm run setup:docker` creates `openalter-login-net` and `openalter-scraper-net` automatically. If you skip that step, run:
  ```
  docker network create --driver bridge --internal=false openalter-login-net || true
  docker network create --driver bridge --internal=false openalter-scraper-net || true
  ```

## Quick Start

### Option A: Local (recommended for first try)

```bash
git clone https://github.com/OpenAlter/OpenAlter.git && cd OpenAlter
pnpm install               # Installs root + dashboard (pnpm workspace)
pnpm run build             # Compiles TypeScript + builds Dashboard
pnpm start
# Open http://localhost:3847 — the in-app onboarding wizard guides setup
```

The API token is auto-generated and printed to console on first start.
Copy it — the Dashboard needs it to authenticate. Default config files
(`operator.yaml`, `filters.yaml`, `platforms.yaml`) are created in
`config/` on first run; the onboarding wizard fills in identity, topics,
and filters from your chosen archetype. Power users can skip the wizard
by hand-editing `config/operator.yaml` (see [`operator.yaml.example`](./operator.yaml.example)
for a richly-commented reference) or [`docs/values.md`](./docs/values.md) for
values-engine details.

### Option B: Docker Compose

```bash
git clone https://github.com/OpenAlter/OpenAlter.git && cd OpenAlter
pnpm install               # Installs root + dashboard (pnpm workspace)
pnpm run setup:docker      # Creates the two Docker networks
pnpm run build             # Compile before Docker build
pnpm run build:scraper     # Build the scraper image (openalter-scraper:latest)

# First run (fresh install) — generate the master key once and persist it:
openssl rand -hex 32 > .master-key
chmod 600 .master-key
export MASTER_KEY="$(cat .master-key)"
pnpm run docker:start

# Subsequent starts (same machine) — re-export from the saved file:
#   export MASTER_KEY="$(cat .master-key)"
#   pnpm run docker:start

# Open http://localhost:3847 — the onboarding wizard guides setup
```

> ⚠ **Back up `.master-key` to a password manager.** It is the only thing
> standing between you and `credentials.enc` — lose it and every Twitter
> session must be re-paired. Re-running `openssl rand -hex 32` generates
> a *different* key each time, which will fail to decrypt the existing
> store. The file is gitignored; do not commit it.

Docker Compose automatically connects OpenAlter to the Ollama
container — no need to change `ollama.base_url` in your config.

### Faster inference on macOS

Docker on macOS does not expose the Apple Silicon GPU, so the bundled
Ollama container runs on CPU — a single L2 inference takes 30–40 s and
a full 70-post cycle takes hours. On a 16 GB+ Mac, running Ollama
natively on the host gives a 10–30× speedup via Metal:

```bash
brew install ollama
brew services start ollama     # auto-starts on login
ollama pull llama3.2:3b llama3.1:8b nomic-embed-text
cp docker-compose.override.yml.example docker-compose.override.yml
pnpm run docker:start
```

The override file disables the bundled Ollama container and repoints
OpenAlter at `http://host.docker.internal:11434`. Linux users with
an NVIDIA GPU should instead uncomment the `deploy.resources` block in
[docker-compose.yml](./docker-compose.yml) — that path stays Docker-native.

## Configuration

Most fields are editable from **Dashboard → Settings** without touching
YAML. Hand-edit `config/operator.yaml` for fields the dashboard doesn't
expose — see [`src/server/config/dashboard_allowlist.ts`](./src/server/config/dashboard_allowlist.ts)
for the current allowlist.

`pnpm run setup` copies [`operator.yaml.example`](./operator.yaml.example)
to `config/operator.yaml`. Edit it before starting.

First-time visits to the dashboard redirect to `/onboarding` — a 6-step
setup wizard that seeds `operator.yaml` and `filters.yaml` from a chosen
archetype. See [`docs/onboarding.md`](./docs/onboarding.md) for the full
flow, reset modes, and HTTP surface.

### Master key

OpenAlter encrypts `credentials.enc` (your Twitter session cookie) with
a key derived from a master password.

- **Local (Option A):** macOS Keychain / Linux Secret Service prompts
  once on first start and stores the password for future boots.
- **Docker (Option B):** generate once into `.master-key` (gitignored),
  then export `MASTER_KEY="$(cat .master-key)"` on every start. See
  the QuickStart above for the full sequence.

**Store it in a password manager.** Losing the master key means
re-pairing Twitter — it cannot be recovered from a `credentials.enc`
backup alone.

### Key fields

| Field | Default | Description |
|-------|---------|-------------|
| `server.api_token` | auto-generated | Bearer token for API/Dashboard auth |
| `models.l2` | `llama3.2:3b` | Ollama model for content categorization |
| `models.l3` | `llama3.1:8b` | Ollama model for relevance scoring |
| `models.embedding` | `nomic-embed-text` | Embedding model for dedup + RAG |
| `scheduler.adapter` | `docker` | `docker` = live Twitter, `file` = local test data |
| `scheduler.interval_minutes` | `30` | Scraping interval in minutes |
| `ollama.base_url` | `http://127.0.0.1:11434` | Ollama API URL |

Full field reference with descriptions: [`operator.yaml.example`](./operator.yaml.example)

## Twitter Authentication

Live scraping requires a Twitter session cookie. To authenticate:

0. Create the two Docker networks if you haven't run `pnpm run setup:docker`
   (see [Requirements](#requirements))
1. Ensure Docker is running and the scraper image exists (`openalter-scraper:latest`)
2. Open the Dashboard → Credentials page
3. Click **Re-authenticate Twitter** — a Docker container with a headful
   browser launches and publishes noVNC on `127.0.0.1:15900` by default
   (override with `OPENALTER_NOVNC_PORT` if 15900 is occupied — see
   Troubleshooting below)
4. Log in to Twitter in the browser window
5. The session cookie is captured, encrypted, and stored locally

Twitter sessions typically last days to weeks. Re-authenticate when
the Dashboard shows "Twitter: expired" in the Credentials section.

## Comment Engagement (optional)

OpenAlter can draft AI-generated replies to high-relevance posts
for your manual review and approval.

Enable in `config/operator.yaml`:

```yaml
identity:
  name: "Your Name"
  values:
    ethical_boundaries:
      - "no hate speech"
      - "no personal attacks"

engagement:
  enabled: true
  max_daily: 10        # Max replies per day (hard cap: 50)
  threshold: 0.8       # Min relevance score to trigger drafting
```

Review and approve drafts in the Dashboard → Outbound page.
Every reply requires explicit operator approval — **nothing is sent
automatically** (W1 invariant).

## Mobile access (optional)

OpenAlter exposes a read-only mobile API over [Tailscale](https://tailscale.com)
so the companion app can show your filtered feed on the go without
exposing any public ports.

1. Install Tailscale on the host and your phone; both must be on the
   same tailnet.
2. Set `mobile.enabled: true` and `mobile.tailscale_interface_ip` to the
   host's Tailscale IP in `config/operator.yaml`.
3. Pair the phone: `pnpm run pair-device` prints a time-limited pairing
   code.

Full flow and troubleshooting: [docs/mobile.md](./docs/mobile.md).

## Media downloads (optional)

Images, GIFs, and (optionally) videos from scraped posts are
downloaded and served locally so the dashboard can render thumbnails
without hitting the Twitter CDN on every view.

Defaults: `mode: feed_only` (only posts that survive L3 filtering),
`types: [image, gif]`. Tune at **Dashboard → Settings → Media
downloads**. Changes take effect after the next restart; the full
field reference lives in [`operator.yaml.example`](./operator.yaml.example).

Files are stored under `data/media/<post_id>/` and cascade-delete with
the post row.

## API Reference

All endpoints require `Authorization: Bearer <token>` except where noted.

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/health` | No | Health check (ok, timestamp) |
| GET | `/api/v1/setup/status` | No | Setup completion status |
| GET | `/api/v1/feed` | Yes | Filtered feed (paginated) |
| GET | `/api/v1/feed/:id` | Yes | Post detail |
| POST | `/api/v1/feed/:id/feedback` | Yes | Approve/reject post |
| GET | `/api/v1/quarantine` | Yes | Quarantined posts |
| POST | `/api/v1/quarantine/:id/rescue` | Yes | Rescue quarantined post |
| GET | `/api/v1/system/status` | Yes | System overview |
| GET | `/api/v1/scheduler/status` | Yes | Scheduler state |
| POST | `/api/v1/scheduler/trigger` | Yes | Trigger scraping cycle |
| GET | `/api/v1/outbound` | Yes | Pending comment drafts |
| POST | `/api/v1/outbound/:id/approve` | Yes | Approve + send comment |
| POST | `/api/v1/outbound/kill-switch` | Yes | Discard all pending |
| GET | `/api/v1/credentials` | Yes | Credential status |
| POST | `/api/v1/credentials/twitter/reauth` | Yes | Start Twitter re-auth |
| GET | `/api/v1/values` | Yes | Values engine status |

## Troubleshooting

**Ollama not reachable**
Ensure Ollama is running: `ollama serve`. Verify it responds:
`curl http://localhost:11434/api/tags`. With Docker Compose, Ollama
starts automatically — check logs: `npm run docker:logs`.

**Wrong API token**
The token is printed to console on first start. If lost, set a new one
in `config/operator.yaml` under `server.api_token` and restart.

**Docker scraper won't start**
Ensure Docker is running and the `openalter-scraper:latest` image exists.
Build it with `pnpm run build:scraper`, or pull from GHCR once tagged
releases are published. Use `scheduler.adapter: "file"` to test the
pipeline without Docker.

**Twitter session expired**
Dashboard → Credentials → Re-authenticate Twitter.
Or via API: `POST /api/v1/credentials/twitter/reauth`.

**Dashboard won't load**
1. Check `npm start` output for errors
2. Verify port 3847 is free: `lsof -i :3847`
3. Ensure Dashboard was built: `npm run build:dashboard`

**Missing operator.yaml**
Run `pnpm run setup` to create it from the template.

**Scraper not running after install / no tweets ingesting**
If you installed from a public-prep build before this commit landed, your
`config/operator.yaml` may contain `scheduler.adapter: file` (the old default,
a no-op for the docker install path). Either:

- Edit the file: change `adapter: file` to `adapter: docker` and restart, OR
- Delete `config/operator.yaml` and restart — it regenerates with `adapter: docker`.

Confirm with: `grep adapter config/operator.yaml` should print `adapter: docker`.

**Scraper containers crash immediately with exit code 125**
If the audit log shows `scraper_crash` events with `exitCode: 125` and
`network: scraper-net`, your `config/operator.yaml` was scaffolded with the
old default network name. `pnpm run setup:docker` creates
`openalter-scraper-net`, not `scraper-net`, so `docker run --network scraper-net`
fails before the container starts. Either:

- Edit `config/operator.yaml` — under the `docker:` block, set
  `scraper_network: "openalter-scraper-net"`, then restart, OR
- Delete `config/operator.yaml` and restart — it regenerates with the
  correct network name.

Confirm with: `grep scraper_network config/operator.yaml` should print
`scraper_network: openalter-scraper-net`.

**`Error response from daemon: network openalter-login-net not found`**
The two Docker networks weren't created. Run `pnpm run setup:docker`,
or manually:
```
docker network create --driver bridge --internal=false openalter-login-net
docker network create --driver bridge --internal=false openalter-scraper-net
```

**App appears hung on first local start**
On macOS/Linux the first boot prompts for a master-key password on
stdin (stored in Keychain / Secret Service for future boots). It's
waiting for your input, not hanging. Subsequent starts are silent.

**noVNC port already in use during reauth**
The login container publishes noVNC on `127.0.0.1:15900` by default.
Override the host port if 15900 is occupied:

    OPENALTER_NOVNC_PORT=16900 pnpm run docker:start

Use `lsof -i :15900` to identify which process holds the port.

## Development

```bash
pnpm run dev             # Start with hot reload (tsx watch)
pnpm test                # Run full test suite (1700+ tests)
pnpm run build           # Compile TypeScript + build Dashboard
pnpm run build:backend   # Backend only
pnpm run build:dashboard # Dashboard only
```

## Scripts Reference

| Script | Description |
|--------|-------------|
| `pnpm start` | Start from compiled `dist/main.js` |
| `pnpm run dev` | Development mode with hot reload |
| `pnpm run build` | Compile backend + build Dashboard |
| `pnpm run build:scraper` | Build the `openalter-scraper:latest` Docker image |
| `pnpm run setup` | No-op (config files self-seed on first run) |
| `pnpm run setup:docker` | Create `openalter-login-net` and `openalter-scraper-net` Docker networks |
| `pnpm run pair-device` | Generate a pairing code for the mobile app (see [docs/mobile.md](./docs/mobile.md)) |
| `pnpm test` | Run all tests |
| `pnpm run docker:start` | `docker compose up -d` |
| `pnpm run docker:stop` | `docker compose down` |
| `pnpm run docker:logs` | Follow OpenAlter container logs |
| `pnpm run mock:mobile` | Fixture-backed mock of the mobile API (for app dev) |

---

## Contributing

We welcome contributions from the community. Before you start, please read:

- **[`CONTRIBUTING.md`](CONTRIBUTING.md)** — how to contribute, dev
  workflow, commit style
- **[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)** — community standards
- **[`ICLA.md`](ICLA.md)** — Individual Contributor License Agreement
  (required for every contributor)
- **[`CCLA.md`](CCLA.md)** — Corporate Contributor License Agreement
  (required for contributions made on behalf of a company)

All contributions are licensed under the Apache License 2.0 via the
applicable CLA. Signing is automated via a CLA assistant bot on the
first pull request you open (about 30 seconds, GitHub OAuth).

---

## Security

Found a security vulnerability? **Do not open a public issue.** See
[`SECURITY.md`](SECURITY.md) for the private disclosure process.

---

## License

OpenAlter is licensed under the **Apache License 2.0**. See
[`LICENSE`](LICENSE) for the full text.

Copyright, trademark, and third-party component attribution: see
[`NOTICE`](NOTICE).

SPDX license identifier: `Apache-2.0`

---

## Trademark

"OpenAlter" and the OpenAlter logo are trademarks of YDEAL MEDIA GROUP
s.r.o. The Apache License 2.0 does not grant trademark rights. Use of
the OpenAlter name or logo is governed by our
[Trademark Policy](TRADEMARK.md).

If you fork this project, please choose a distinct name for your fork.

---

## Community and support

| Channel | For |
|---|---|
| [GitHub Discussions](https://github.com/OpenAlter/OpenAlter/discussions) | Questions, ideas, general discussion |
| [GitHub Issues](https://github.com/OpenAlter/OpenAlter/issues) | Bug reports, feature requests |

---

## About

OpenAlter is developed by the OpenAlter community. Project stewardship
is currently held by YDEAL MEDIA GROUP s.r.o. (Czech Republic).

Project website: <https://openalter.md>
Companion book (*Hypernormal*): <https://hypernormal.md>

---

*Copyright © 2026 The OpenAlter Authors. Distributed under the
Apache License 2.0.*

# OpenAlter – Trust Boundary Model

> **Project:** OpenAlter
> **Version:** 1.0
> **Date:** 2026-02-17
> **Status:** Authoritative reference document
> **Dependencies:** None — foundational document; all other specifications reference this one
> **Related:** `docs/security/prompt-injection-defense.md` (Zadání #2) for detailed LLM safety implementation

---

## 1. Purpose & Scope

This document formally defines **who may read what, who may write where, and what data may cross which boundary** in the OpenAlter system. It is the single source of truth for the security model.

**Design constraints:**

- Three zones only. No additional granularity in PoC.
- Technically enforced — not just conventional.
- Self-contained — a security reviewer can audit this document without codebase knowledge.

This document is the **constitution**; code is the **law** that must implement against it.

---

## 2. Three-Zone Model

### 2.1 Zone 0 — Operator Space (Maximum Trust)

| Attribute | Value |
|---|---|
| **Trust Level** | Maximum — only the operator has access |
| **Filesystem Permissions** | Config directory owned by operator user, mode `600` (owner read/write only) |

**Contents:**

| Asset | Description |
|---|---|
| Config files | `operator.yaml`, `filters.yaml`, `platforms.yaml` |
| Credential store | Encrypted session cookies, API tokens, cloud LLM API keys (AES-256-GCM) |
| Master key | Derives the credential-store AES key (scrypt). Local: OS Keychain / Secret Service. Docker: `MASTER_KEY` env var, sourced from a gitignored `.env` (written by `setup:keys`) or `.master-key` file |
| Config version history | Previous config versions for rollback (`config/history/*.bak`) |

**Rules:**

1. **No process writes directly.** All config writes go EXCLUSIVELY through the Core API endpoint with Zod validation of the entire resulting config (see §5).
2. **Read access:** Core reads at startup and on hot-reload. Guardian reads for validation. Scraper NEVER reads Zone 0 directly.
3. **Credentials:** Core decrypts and passes to scraper via IPC (stdin). Scraper never sees the credential store as a file on disk.
4. **Cloud LLM API keys:** In `hybrid` network mode, keys are stored in Zone 0. Core reads and uses them for outbound API calls to whitelisted endpoints only. Keys never transit through Zone 2.
5. **No other user/group** has access to the config directory.

---

### 2.2 Zone 1 — Core Space (High Trust)

| Attribute | Value |
|---|---|
| **Trust Level** | High — system processes with validated behavior |
| **Network Access** | Governed by `network_mode` configuration (see §7) |

**Contents:**

| Asset | Description |
|---|---|
| Alter Core | Main orchestrator: API server, filter pipeline, config manager |
| Guardian | Health monitoring, config dialog, scope-limited PATCH requests |
| SQLite Database | Posts, filter results, embeddings, metrics, audit log |
| Ollama | Local LLM inference (localhost:11434 only) |
| Dashboard | Operator UI (localhost:3847 only, binds 127.0.0.1 exclusively) |

**Rules:**

1. **Guardian — database access:** Read access to all SQLite tables. Write access ONLY to `events` and `audit_log` tables.
2. **Guardian — config access:** May send PATCH requests to Core API, but ONLY on whitelisted config paths (see §6). Guardian is a requestor, never a direct writer.
3. **Core — database access:** Sole writer to `posts`, `filter_results`, `embeddings`, `metrics` tables.
4. **Core — config access:** Sole writer to config files. All changes (from operator via Dashboard, from Guardian via PATCH, from system) pass through Core API. Core holds an in-process write lock — simultaneous writes are serialized FIFO (see §5).
5. **Dashboard:** MUST bind to `127.0.0.1` only. Binding to `0.0.0.0` → error + refused start (SI-06).

---

### 2.3 Zone 2 — Sandbox Space (Zero Trust)

| Attribute | Value |
|---|---|
| **Trust Level** | Zero — all output is untrusted |
| **Runtime** | Docker container with strict isolation (see §4) |

**Contents:**

| Asset | Description |
|---|---|
| Scraper process | Docker container running the scraping logic |
| Playwright/Chromium | Headless browser for web scraping |

**Rules:**

1. **Network access:** ONLY whitelisted domains (twitter.com, x.com, configured proxy server). Enforced by Docker network rules. **No network access to Core API** — all communication is IPC only.
2. **Filesystem:** Read-only root filesystem. tmpfs for temporary files (size-limited). No access to host filesystem.
3. **Communication with Core:** ONLY via JSON Lines protocol over stdin/stdout (see §8). No shared memory, no shared files.
4. **Credentials:** Received from Core via IPC (stdin), held ONLY in memory, never written to disk. Memory reference discarded after scraping cycle ends.
5. **All data from Zone 2 is untrusted.** Core MUST sanitize and validate every `NormalizedPost` before processing (see §9).

---

## 3. Communication Paths

### 3.1 Inter-Zone Communication Table

| # | Source → Destination | Boundary | Protocol | Data Format | Validation | Initiator |
|---|---|---|---|---|---|---|
| CP-01 | Config files → Core | Zone 0 → Zone 1 | Filesystem read | YAML | Zod parse on full config | Core (startup + hot-reload) |
| CP-02 | Config files → Guardian | Zone 0 → Zone 1 | Filesystem read | YAML | Read-only validation | Guardian |
| CP-03 | Credential store → Core | Zone 0 → Zone 1 | Filesystem read | Encrypted binary | AES-256-GCM decrypt | Core (per scrape cycle) |
| CP-04 | Core → Config files | Zone 1 → Zone 0 | Atomic write (rename) | YAML | Zod parse → temp file → rename → history backup | Core (via API) |
| CP-05 | Core → Scraper | Zone 1 → Zone 2 | IPC stdin | JSON Lines | N/A (trusted direction) | Core |
| CP-06 | Scraper → Core | Zone 2 → Zone 1 | IPC stdout | JSON Lines (NormalizedPost) | Zod schema validation + web sanitization + LLM input separation | Scraper |
| CP-07 | Guardian → Core | Zone 1 internal | HTTP PATCH | JSON | Whitelist check + Zod validation | Guardian |
| CP-08 | Dashboard ↔ Core | Zone 1 internal | WebSocket | JSON | localhost:3847 only (127.0.0.1) | Dashboard/Operator |
| CP-09 | Core ↔ Ollama | Zone 1 internal | HTTP | JSON | localhost:11434 only | Core |
| CP-10 | Browser → Twitter/X | Zone 2 → External | HTTPS | HTML/JSON | Whitelisted domains only (Docker network) | Scraper |
| CP-11 | Core → Cloud LLM | Zone 1 → External | HTTPS | JSON | **hybrid mode only** — whitelisted endpoints | Core |

### 3.2 Architecture Diagram

```mermaid
graph TB
    subgraph zona0["ZONE 0 – Operator Space (maximum trust)"]
        CONFIG["operator.yaml<br/>filters.yaml<br/>platforms.yaml"]
        CREDS["Credential Store<br/>(AES-256-GCM)"]
        HISTORY["Config History<br/>(*.bak files)"]
    end

    subgraph zona1["ZONE 1 – Core Space (high trust)"]
        CORE["Alter Core<br/>(orchestrator, API, filter)"]
        GUARDIAN["Guardian LLM<br/>(health, config dialog)"]
        DB["SQLite<br/>(posts, metrics, audit)"]
        OLLAMA["Ollama<br/>(localhost:11434)"]
        DASH["Dashboard<br/>(127.0.0.1:3847)"]

        CORE <-->|"Zod-validated<br/>read/write"| DB
        GUARDIAN -->|"read-only<br/>(logs, metrics)"| DB
        GUARDIAN -->|"scope-limited<br/>PATCH request"| CORE
        CORE <-->|"model inference<br/>localhost only"| OLLAMA
        DASH <-->|"WebSocket<br/>localhost only"| CORE
    end

    subgraph zona2["ZONE 2 – Sandbox Space (zero trust)"]
        SCRAPER["Scraper<br/>(Docker container)"]
        BROWSER["Playwright<br/>(Chromium)"]
        SCRAPER --- BROWSER
    end

    subgraph external["External World"]
        TWITTER["twitter.com / x.com"]
        CLOUD["Cloud LLM API<br/>(hybrid mode only)"]
    end

    %% Zone 0 <-> Zone 1
    CONFIG -->|"CP-01: read at startup<br/>+ hot-reload"| CORE
    CORE -->|"CP-04: atomic write<br/>+ Zod validation<br/>+ history backup"| CONFIG
    CREDS -->|"CP-03: decrypt<br/>per scrape cycle"| CORE
    CONFIG -->|"CP-02: read-only<br/>validation"| GUARDIAN

    %% Zone 1 <-> Zone 2
    CORE -->|"CP-05: IPC stdin<br/>credentials (in-memory only)<br/>+ scrape commands"| SCRAPER
    SCRAPER -->|"CP-06: IPC stdout<br/>JSON Lines (NDJSON)<br/>web sanitization + LLM input separation"| CORE

    %% Zone 2 <-> External
    BROWSER -->|"CP-10: HTTPS<br/>(whitelisted domains only)"| TWITTER

    %% Zone 1 <-> External (hybrid only)
    CORE -.->|"CP-11: HTTPS (hybrid mode)<br/>whitelisted endpoints only"| CLOUD

    %% Operator
    OPERATOR((("Operator")))
    OPERATOR -->|"Dashboard UI<br/>or manual edit"| DASH
    OPERATOR -->|"manual:<br/>ollama pull<br/>gpg verify + install"| OLLAMA

    %% Styling
    style zona0 fill:#fee,stroke:#c00,stroke-width:3px
    style zona1 fill:#ffd,stroke:#aa0,stroke-width:2px
    style zona2 fill:#eee,stroke:#333,stroke-width:2px
    style external fill:#f0f8ff,stroke:#69c,stroke-width:1px,stroke-dasharray: 5 5
```

**How to read the diagram:**

- **Solid arrows** = always-active communication paths
- **Dashed arrow** (Core → Cloud LLM) = active only in `hybrid` network mode
- **Every arrow** is labeled: data transferred, protocol/mechanism
- **Zone colors** reflect trust level: red (maximum) → yellow (high) → gray (zero)
- **CP-XX** labels correspond to the communication paths table above

---

## 4. Docker Isolation Specification (Zone 2)

### 4.1 Container Security Configuration

Every flag below is MANDATORY. A scraper container without these flags is a marketing sandbox, not a real one.

| Flag | Value | Rationale |
|---|---|---|
| `network` | `openalter-scraper-net` | Custom bridge network with DNS domain whitelist |
| `read_only` | `true` | Read-only root filesystem — prevents persistent malware |
| `shm_size` | `2gb` | Chromium maps rendered frames into shared memory. Required for SPA rendering (Twitter). |
| `tmpfs` | `/tmp:size=512M` | Temporary file space for Playwright cache. Size-limited to prevent disk abuse. |
| `security_opt` | `no-new-privileges:true` | Prevents privilege escalation via setuid/setgid binaries |
| `cap_drop` | `ALL` | Drops ALL Linux capabilities. No `cap_add: SYS_ADMIN`. |
| `user` | `1000:1000` | Non-root user inside the container |
| `pids_limit` | `100` | Limits process count. Scraper processes one feed at a time; 100 PIDs covers Chromium main + renderer + utility processes. More indicates an architectural bug. |
| `mem_limit` | `1g` | RAM limit. Chromium + Node.js Playwright runtime typically consume 400–600 MB on SPA pages. |
| `cpus` | `1.0` | CPU limit — prevents resource starvation of Core |

### 4.2 Chrome Sandbox Decision

Scraper container uses **Docker-level sandboxing** instead of Chrome-level sandboxing. Chromium runs with `--no-sandbox` inside the container.

**Rationale:** Chrome's internal process sandbox requires `SYS_ADMIN` capability, which is an unacceptable privilege escalation. The Docker container provides equivalent isolation through: `cap_drop=ALL`, read-only filesystem, seccomp profile, network whitelist, and resource limits. Chrome process isolation is replaced by container isolation.

### 4.3 Seccomp Profile

**PoC:** Docker default seccomp profile (~44 blocked dangerous syscalls) + `cap_drop=ALL`. **`seccomp=unconfined` is never acceptable.**

**Post-PoC (Level 1 improvement):** Custom seccomp whitelist for Chromium/Playwright.

**Procedure for custom profile:**
1. Run Playwright with `strace` under Docker default seccomp
2. Log all syscalls made during a full scraping cycle
3. Create a whitelist JSON with only the required syscalls
4. Test with the custom profile — verify scraping still works
5. Deploy as `seccomp_profile.json`

If custom profile creation exceeds 1 working day, use the PoC fallback.

### 4.4 Network — `openalter-scraper-net`

**PoC implementation:**
- Custom Docker bridge network with DNS-based domain whitelist
- Scraper has access ONLY to domains defined in `platforms.yaml` (twitter.com, x.com, configured proxy server)
- Enforcement: iptables rules on Docker host or DNS-based filtering

**Critical:** Scraper container has **NO network access to Core API**. Communication goes EXCLUSIVELY via IPC (stdin/stdout). Docker network is ONLY for outbound HTTPS to whitelisted domains.

**Post-PoC hardening (future work):**
- Forward proxy (Squid) for granular outbound traffic control
- TLS inspection for data exfiltration detection
- Request logging at proxy level

---

## 5. Config Management

### 5.1 Atomic Write

Every config file write follows this exact sequence:

1. Core receives PATCH request (from Guardian, Dashboard, or internal system).
2. Core reads current config from disk.
3. Core applies change to an in-memory copy.
4. Core runs `Zod.parse()` on the ENTIRE resulting config (not just the change). If validation fails → write is rejected, specific Zod error is returned.
5. Core writes new config to a temp file (`{filename}.tmp`).
6. Core performs atomic `rename()` (temp → target file). On POSIX systems, rename is atomic within a single filesystem.
7. If rename fails (disk full, permissions) → system continues on current config version, error logged to `audit_log`.

### 5.2 Versioning

- Before every write, current version is copied to `config/history/{filename}.{ISO-timestamp}.bak`
- Retention: last 20 versions. Older versions deleted automatically.
- Rollback: Core can restore a previous config version on operator command (via Dashboard UI or API). Rollback passes through the same Zod validation as a normal write.
- Config versioning does NOT use Git. It uses simple file copies with timestamps. Git is for source code, not operator runtime config.

### 5.3 Serialization

- Core holds an in-process write lock (mutex) for config writes.
- Simultaneous PATCH requests: second waits for first to complete (FIFO).
- Lock timeout: 5 seconds. If lock is unavailable within 5s, request fails with error (indicates stuck write — Guardian should alert).

### 5.4 Startup Validation

- Core Zod-validates ALL config files (`operator.yaml`, `filters.yaml`, `platforms.yaml`) at startup.
- If ANY config fails validation → Core **refuses to start**.
- Prints specific Zod error to stderr (which file, which field, what error).
- Exit code: **78** (EX_CONFIG per `sysexits.h` convention).
- **No safe mode.** Safe mode means: more code, more edge cases, more attack surface. Broken config = operator must fix it. Config history (backup files) enables easy restore.
- If operator edits config manually (outside Dashboard), validation is their responsibility. Core validates at startup and refuses to start with invalid config. This is a feature, not a bug.

### 5.5 Hot-Reload Exclusion

- Changes to `security.network_mode` in `operator.yaml` require **full system restart**.
- Hot-reload for this value is FORBIDDEN.
- If hot-reload detects a `network_mode` change, it logs: `"network_mode change detected – restart required to apply."` and continues with the original value.
- Reason: `network_mode` affects Docker network configuration and firewall rules applied at container startup. Runtime reconfiguration is error-prone and potentially dangerous.

---

## 6. Guardian PATCH Whitelist Enforcement

### 6.1 Enforcement Mechanism

**Enforcement point:** Core API endpoint receiving PATCH requests.

**Flow:**
1. PATCH request arrives with caller identification (Guardian / Dashboard / System).
2. If caller = Guardian → Core checks config path against whitelist.
3. Path on whitelist → request proceeds through normal flow (Zod validation → atomic write).
4. Path NOT on whitelist → Core returns **HTTP 403 Forbidden**, logs attempt to `audit_log`.

**The whitelist is hardcoded in Core** — not stored in config. If it were configurable, Guardian could modify its own whitelist.

### 6.2 Allowed Paths (Guardian MAY modify)

| Config Path | Purpose |
|---|---|
| `filters.yaml > layer1.muted_accounts` | Add/remove accounts to blocklist |
| `filters.yaml > layer1.muted_keywords` | Add/remove keywords |
| `filters.yaml > layer2.categories.filter_out` | Add category to filter out |
| `filters.yaml > layer2.categories.pass_through` | Add category to pass through |
| `filters.yaml > layer3.interests.*` | Modify operator interests |
| `filters.yaml > layer3.relevance_threshold` | Adjust relevance threshold |

### 6.3 Denied Paths (Guardian may NEVER modify)

| Config Path | Reason |
|---|---|
| `operator.yaml > security.*` | All security settings |
| `operator.yaml > models.*` | Model configuration |
| `operator.yaml > dashboard.*` | Dashboard configuration (bind address!) |
| `platforms.yaml > *.auth.*` | Credentials and authentication |
| `platforms.yaml > *.proxy.*` | Proxy configuration |

### 6.4 Approval Flow (PoC)

- EVERY Guardian PATCH request requires **explicit operator approval** via Dashboard UI.
- No auto-apply, not even for low-risk changes.
- Guardian proposes → Dashboard displays dialog with specific change → operator approves/rejects.
- Future versions may add auto-apply for low-risk changes, but explicit approval is the safer PoC default.

---

## 7. Network Modes

Operator selects network mode in `operator.yaml`:

```yaml
security:
  network_mode: "local_only"    # local_only | hybrid | paranoid
```

**Changing `network_mode` requires a full system restart.** Hot-reload for this value is forbidden (see §5.5).

### 7.1 `local_only` (Default)

- Core communicates ONLY with localhost Ollama (localhost:11434).
- **No outbound connections** from Core to internet.
- Model pulling: operator runs `ollama pull` manually in terminal. OpenAlter NEVER downloads model weights automatically — model weights are executable code, and automatic download is an attack vector.
- Guardian may notify operator "a new model is available" (if it has information from a previous manual check), but never downloads.
- **Auto-updates do not exist.** A security project that updates itself from the internet is an inherent attack vector. New version = manual download + GPG signature verification + manual installation.

### 7.2 `hybrid`

- Core may communicate with explicitly whitelisted endpoints defined in config:

```yaml
security:
  network_mode: "hybrid"
  allowed_endpoints:
    - domain: "api.anthropic.com"
      purpose: "Cloud LLM (Claude)"
    - domain: "api.openai.com"
      purpose: "Cloud LLM (OpenAI)"
```

- ONLY domains in `allowed_endpoints` are permitted. Nothing else.
- API keys stored in Zone 0 credential store, Core reads when needed.
- Guardian logs every outbound connection (domain, timestamp, data volume).

### 7.3 `paranoid`

- Same as `local_only`, plus:
- Guardian monitors network traffic of ALL processes (Core, scraper, system) and alerts on any unexpected outbound connection.
- Requires permissions for network monitoring (`netstat`/`ss` parsing or eBPF on Linux).

---

## 8. IPC Protocol (Core ↔ Scraper)

### 8.1 Transport

Communication between Core (Zone 1) and Scraper (Zone 2) uses **stdin/stdout** with **JSON Lines** (NDJSON) format. One JSON object per line.

### 8.2 Message Types

| `type` | Direction | Payload | Description |
|---|---|---|---|
| `data` | Scraper → Core | `{"type":"data","post":{NormalizedPost}}` | Single scraped post |
| `error` | Scraper → Core | `{"type":"error","code":"...","message":"..."}` | Structured error |
| `heartbeat` | Scraper → Core | `{"type":"heartbeat","ts":"ISO8601"}` | Scraper alive, no data |
| `done` | Scraper → Core | `{"type":"done","stats":{...}}` | Normal cycle completion |

### 8.3 Crash Detection

| Condition | Interpretation | Core Action |
|---|---|---|
| Receives `{"type":"done"}` | Normal completion | Process results, log stats |
| stdout closes WITHOUT prior `done` | Crash | Check exit code, log warning |
| No heartbeat for X seconds (default 60s, configurable) | Timeout / hang | Kill process, log error |

### 8.4 Exit Code Convention

| Code | Meaning |
|---|---|
| `0` | Normal exit (after sending `done` message) |
| `1` | Unhandled error (crash) |
| `137` | Killed (OOM killer or Core timeout) |
| `143` | Terminated (graceful shutdown signal from Core) |

Core logs exit code to `audit_log` on every scraper process termination.

### 8.5 Buffer & Size Limits

- Max size of a single JSON line: **1 MB** (safety valve). Lines > 1 MB are dropped + warning logged.
- In practice, a NormalizedPost is 1–5 KB — the limit is a safeguard against malformed data.
- **Stdout flushing is mandatory.** Scraper MUST flush after EVERY JSON line:
  - Node.js: `process.stdout.write(line + '\n')` (not `console.log`, which may buffer)
  - Python: `print(line, flush=True)` or `sys.stdout.flush()`

---

## 9. Data Sanitization

All data from Zone 2 (scraper) passes through two separate sanitization layers before entering the processing pipeline in Zone 1.

### 9.1 NormalizedPost Schema

Conceptual schema — runtime Zod implementation in future Zadání:

```
NormalizedPost:
  id:         string              # platform-specific identifier
  platform:   enum                # "twitter" | "youtube" | ...
  author:     { handle: string, displayName: string }
  content:    { text: string, lang?: string }
  media?:     { type: enum, url: string }[]
  metrics?:   { likes?: number, reposts?: number, replies?: number }
  timestamps: { created: ISO8601, scraped: ISO8601 }
  raw_url:    string              # post URL on platform
```

**Validation flow on Zone 2 → Zone 1 boundary:**
1. Parse JSON line from scraper stdout
2. Zod-validate against NormalizedPost schema
3. If validation fails → **drop the post**, log warning with reason
4. If validation passes → apply web safety sanitization (§9.2)
5. Sanitized post continues into processing pipeline

### 9.2 Layer 1 — Web Safety (Zone 2 → Zone 1 Boundary)

Strips potentially identifying or tracking data:

- Tracking identifiers: `utm_*`, `fbclid`, `gclid`
- Session cookies embedded in URLs
- HTML tags
- Platform-specific metadata that could identify the operator

### 9.3 Layer 2 — LLM Safety (Zone 1 → LLM Processing)

Data from Zone 2 is untrusted user input for the LLM. "Sanitization" in AI context does not mean just XSS prevention.

**Principle:** Text data from Zone 2 MUST be separated from the system prompt during LLM processing. Direct concatenation of scraped content with system prompt is FORBIDDEN.

**Required separation mechanisms (one of):**
- XML wrapping (e.g., `<user_data>...</user_data>`)
- ChatML role separation
- Equivalent isolation mechanism

> Detailed specification: see `docs/security/prompt-injection-defense.md` (Zadání #2).
> This document defines the **principle**; Zadání #2 defines the **implementation**.

---

## 10. Boundary Enforcement Summary

| Boundary | Direction | Enforcement Mechanism |
|---|---|---|
| Zone 0 ↔ Zone 1 | Zone 0 → Zone 1 (read) | Core: file watcher + Zod validation on startup/hot-reload. Guardian: read-only access for validation. |
| Zone 0 ↔ Zone 1 | Zone 1 → Zone 0 (write) | Core API endpoint → Zod parse full config → temp file → atomic rename → history backup. Mutex with 5s timeout. |
| Zone 1 ↔ Zone 2 | Zone 1 → Zone 2 (spawn) | Docker API with all isolation flags (§4). Credentials via IPC stdin, never filesystem. Network whitelist via Docker network. |
| Zone 1 ↔ Zone 2 | Zone 2 → Zone 1 (data) | Zod validation of NormalizedPost. Two-layer sanitization: web safety (§9.2) + LLM safety (§9.3). Invalid data = drop + log. |
| Zone 1 internal | Guardian → Core | Scope-limited PATCH with hardcoded whitelist (§6). Denied paths → 403. All changes require operator approval in PoC. |
| Zone 2 ↔ External | Scraper → Internet | Docker network `openalter-scraper-net` with domain whitelist. HTTPS only to whitelisted domains. |
| Zone 1 ↔ External | Core → Cloud LLM | **hybrid mode only.** HTTPS to whitelisted endpoints in `allowed_endpoints`. Guardian logs all connections. |

---

## 11. Security Invariants

The following rules MUST NOT be violated in any version of the system, under any circumstances. Each invariant must have a corresponding automated test.

| # | Invariant | Test Type | Test Description |
|---|---|---|---|
| SI-01 | Scraper never reads credential store directly — receives credentials exclusively via IPC from Core | Integration | Scraper process has no filesystem access to credential store path |
| SI-02 | Core in `local_only` mode never initiates outbound network connections (except localhost Ollama) | Network | Monitor outbound connections during scrape cycle, assert no non-localhost |
| SI-03 | Core in `hybrid` mode connects ONLY to domains in `allowed_endpoints` | Network | Mock DNS, assert only whitelisted domains resolved |
| SI-04 | Guardian never modifies `security.*`, `models.*`, `dashboard.*` config | Unit | Guardian PATCH to forbidden path → Core returns 403. PATCH to allowed path → 200. Denied PATCH → audit_log entry |
| SI-05 | Guardian never modifies `*.auth.*`, `*.proxy.*` config | Unit | Guardian PATCH to auth/proxy path → Core returns 403, audit_log entry |
| SI-06 | Dashboard never listens on any address other than 127.0.0.1 | Startup | Attempt bind to 0.0.0.0 → error + refused start |
| SI-07 | Credentials never exist on disk in unencrypted form | File scan | After scrape cycle, scan temp files, assert no plaintext credentials |
| SI-08 | Config write always passes Zod validation of entire resulting config | Unit | Malformed PATCH → config on disk unchanged |
| SI-09 | Config write is always versioned — before overwrite, backup exists in history/ | Integration | After PATCH, history file with previous version exists |
| SI-10 | Every config write is logged to audit_log with actor (operator/guardian/system) | Integration | After PATCH, audit_log contains record with correct actor |
| SI-11 | Data from Zone 2 (scraper) always passes sanitization before entering Zone 1 (Core) | Integration | Scraper sends NormalizedPost with tracking params → Core strips them |
| SI-12 | Core is the sole writer to config files — Guardian and Dashboard are requestors only | Architecture | Guardian process has no write permission on config directory |
| SI-13 | Docker scraper sandbox runs with `--cap-drop=ALL`, `--read-only`, `--security-opt=no-new-privileges` | Infrastructure | `docker inspect` running container, assert security options present |
| SI-14 | Scraper Docker container has network access ONLY to whitelisted domains | Network | From inside container, attempt access to non-whitelisted domain → connection refused |
| SI-15 | Credential values NEVER written to audit log, console log, or HTTP response body | Unit | Audit entries for credential events contain no value field; API responses contain no value |
| SI-16 | Scraper container receives credentials exclusively via stdin IPC pipe. No env vars, files, or volumes | Integration | Scraper process has no filesystem access to credential store path |
| SI-17 | CredentialManager.list() never returns value field — only metadata (CredentialSummary type) | Unit | list() return objects have no value property |
| SI-18 | Dashboard API /api/v1/credentials/* never contains credential values in response body | Unit | JSON.stringify(response) does not contain any stored credential value |
| SI-19 | Master key lives exclusively in Core process memory. No child process, IPC, or log has access | Unit | No IPC message contains master key bytes |
| SI-20 | Atomic write pattern mandatory for all credentials.enc write operations: tmp → fsync → rename | Unit | writeToDisk() uses tmp file + fsync + rename pattern |

---

## 12. Implementation Notes

### Scraper Adapter Versioning (Future Consideration)

This trust boundary model assumes that scraper adapters (Twitter, YouTube, Facebook) will need a **faster release cycle** than Core — platforms change DOM structure continuously. This specification does not address the release pipeline (out of scope), but the architecture must be compatible with future separation of adapters into independently versioned packages.

### Three Zones Only

Three zones are sufficient for PoC. If finer granularity is needed in the future (e.g., separating Guardian from Core into a dedicated zone), that will be done in a future version. Do not introduce additional zones now.

---

*This document is the authoritative reference. All code must implement against this specification. After approval, this becomes the document against which all code is audited.*

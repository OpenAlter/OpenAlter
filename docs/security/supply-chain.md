# Supply Chain Security Policy

_Last updated: 2026-04-18_
_Applies to: OpenAlter_

## Philosophy

OpenAlter runs locally with full access to the operator's machine. Every dependency is attack surface. We minimize dependencies, block postinstall scripts, enforce lockfile integrity, and document every package justification.

## Dependency Inventory

### Core Dependencies

| Package | Version | Purpose | Alternatives considered | Why this one | Maintainer risk |
|---------|---------|---------|------------------------|-------------|----------------|
| better-sqlite3 | ^12.6.2 | Embedded SQLite database driver for audit log, filter results, scheduler state | sql.js (WASM-based), node-sqlite3 (async) | Synchronous API matches our use case, fastest Node SQLite driver, vendored SQLite source (no network fetch) | Low — Joshua Wise, single active maintainer, widely depended upon (~1.2M weekly DL) |
| cors | ^2.8.6 | Cross-Origin Resource Sharing middleware for Express API | Manual header setting | Standard Express middleware, <50 LOC effective, zero transitive deps | Low — Express ecosystem, broadly maintained |
| express | ^5.2.1 | HTTP server framework for REST API | Fastify, Koa, Hono | Mature ecosystem, v5 has minimal deps, team familiarity | Low — OpenJS Foundation project |
| express-rate-limit | ^7.5.1 | API rate limiting middleware — 100 req/15min general, 10 req/1min credentials | Custom middleware | Standard Express rate-limiter, v7+ supports Express 5 natively, zero transitive deps | Low — Nathan Friedly, widely adopted (~4M weekly DL) |
| franc-min | ^6.2.0 | Natural language detection for content classification | cld3-asm, languagedetect | Minimal bundle (~200KB model), no native deps, ESM-only | Medium — single maintainer (wooorm), but minimal surface area |
| helmet | ^8.1.0 | Security HTTP headers middleware | Manual header setting | Standard Express security middleware, well-audited | Low — widely adopted, Adam Baldwin (npm security) involved |
| playwright | ^1.59.1 | Headless-browser scraping for platforms without a stable HTTP API | puppeteer | Multi-browser engine support, first-class Chromium + WebKit + Firefox, active Microsoft stewardship | Medium — downloads browser binaries during install (allowlisted in `onlyBuiltDependencies`; see Postinstall Policy) |
| uuid | ^13.0.0 | UUID v4 generation for post IDs, device IDs, cycle IDs | `crypto.randomUUID()` | Older Node versions didn't have `randomUUID`; kept for uniform API across call sites. Candidate for elimination once minimum Node floor is ≥19 everywhere | Low — uuidjs org, zero transitive deps, >150M weekly DL |
| yaml | ^2.8.2 | YAML parsing for configuration files | js-yaml, yamljs | YAML 1.2 spec compliant, zero transitive deps, maintained | Low — Eemeli Aro, active maintainer |
| zod | ^3.25.76 | Runtime schema validation for API inputs, config, and data | joi, yup, io-ts | Zero deps, TypeScript-first, excellent DX | Low — Colin McDonnell, very active, >20M weekly DL |
| bcrypt | ^6.0.0 | Per-device mobile token hashing. Cost 12, ~200ms verify | argon2, scrypt (node:crypto) | Mature, widely audited, same algo across node.js ecosystem; node:crypto scrypt has no salt-storage envelope so requires a custom wrapper | Low — kelektiv org, 1M+ weekly DL |
| lru-cache | ^11.3.5 | In-memory TTL cache for bcrypt verification results | Manual Map + setTimeout | Battle-tested LRU + TTL with correct eviction; avoids subtle memory leaks from hand-rolled alternatives | Low — Isaac Schlueter (npm co-author), ubiquitous (>100M weekly DL) |
| qrcode-terminal | ^0.12.0 | ASCII QR rendering for `npm run pair-device` CLI | Dashboard-only flow | CLI-only dependency (no runtime path); keeps terminal pairing usable without a browser | Medium — single-maintainer, but low attack surface: CLI-only, output is TTY text |
| rate-limiter-flexible | ^11.0.1 | Per-device token-bucket rate limiting on mobile paths | express-rate-limit (already used for IP-based limits) | Token-bucket semantics per-deviceId solve the shared-NAT-IP problem for Tailscale peers; complements the existing IP limiter | Low — Denis Mazurov, active, ~2M weekly DL |

### Dev Dependencies

| Package | Version | Purpose |
|---------|---------|---------|
| @types/better-sqlite3 | ^7.6.13 | TypeScript types for better-sqlite3 |
| @types/cors | ^2.8.19 | TypeScript types for cors |
| @types/express | ^5.0.6 | TypeScript types for Express v5 |
| @types/node | ^20.19.33 | TypeScript types for Node.js APIs |
| @types/supertest | ^7.2.0 | TypeScript types for supertest |
| supertest | ^7.2.2 | HTTP assertion library for API endpoint testing |
| typescript | ^5.9.3 | TypeScript compiler |
| vitest | ^4.1.0 | Test runner (Vite-native, fast, Jest-compatible API) |

### Eliminated Dependencies

| Package | Why eliminated | Replaced by |
|---------|---------------|-------------|
| ollama (npm) | Unnecessary wrapper (~400 LOC for 3 HTTP endpoints), added transitive deps | Custom `OllamaClient` (~100 LOC, zero deps) |
| Next.js | ~180 transitive deps, SSR not needed for local dashboard | Vite + React (dashboard) |
| lodash / underscore | Utility libraries replaceable with <10 lines of native JS | Native `Array`, `Object`, `String` methods |
| axios / node-fetch | HTTP client libraries unnecessary — only outbound call is to local Ollama | Native `fetch()` (Node 18+) in custom OllamaClient |
| moment | Date library, 300KB+ bundled | Native `Date` and `Intl.DateTimeFormat` |

## Postinstall Policy

All lifecycle scripts (postinstall, preinstall, install) are **blocked by default** via `pnpm.onlyBuiltDependencies`.

| Package | Why it needs lifecycle scripts | Risk assessment |
|---------|-------------------------------|----------------|
| better-sqlite3 | Native C++ addon compilation — compiles SQLite from vendored source via `node-gyp` | Low — compiles from vendored SQLite source bundled in the package, no network access during build |
| playwright | Downloads browser binaries (~180MB) for E2E testing | Medium — downloads from Microsoft CDN, verifies integrity via hash. Used ONLY in dev/CI (Zone 2 sandbox), never in production |

No other packages are permitted to run lifecycle scripts. Adding a new package to the allowlist requires:
1. Justification documented in this file
2. Risk assessment
3. PR review

## Lockfile Policy

- `pnpm-lock.yaml` is committed to git and MUST be present
- CI uses `--frozen-lockfile` (also enforced locally via `.npmrc`)
- `package-lock.json` is forbidden at the repo root (SC-G2 guard)
- **Exception**: `scraper/package-lock.json` IS tracked. The scraper is an
  isolated npm subproject built into its own Docker image; it uses `npm ci`
  for byte-deterministic installs. Its 2 runtime deps (playwright, zod) are
  auditable manually on each change.
- `yarn.lock` is forbidden everywhere
- Every lockfile change in a PR must be reviewed

## Audit Policy

- `pnpm audit --audit-level=high` runs in CI (via `scripts/ci/security-audit.sh`)
- **Critical/High CVE**: blocks merge, fix immediately
- **Moderate CVE**: tracking issue, fix within 7 days
- **Low CVE**: fix in next update wave (monthly)
- Exceptions documented in `audit-exceptions.md`

## Transitive Tree Limits

| Metric | Limit | Current |
|--------|-------|---------|
| Direct deps (core) | ≤15 | 14 |
| Transitive tree (excl. Playwright) | ≤300 | ~230 |
| Packages with lifecycle scripts | only allowlisted | 2 (better-sqlite3, playwright) |

## Forbidden Packages

These packages are explicitly banned from the dependency tree:
`lodash`, `underscore`, `ramda`, `axios`, `node-fetch`, `cross-fetch`, `isomorphic-fetch`, `moment`, `ollama`

Rationale: utility libraries replaceable with <10 lines of code, or eliminated wrappers. CI check (`scripts/ci/security-audit.sh` check 4/5) scans lockfile for these packages and fails the build if found.

## Update Process

See `dependency-update-runbook.md` for the complete process.

## CI Security Pipeline

The following checks run via `scripts/ci/security-audit.sh`:

1. **pnpm audit** — scans for high/critical CVEs
2. **Forbidden lockfiles** — blocks `package-lock.json` and `yarn.lock`
3. **onlyBuiltDependencies** — verifies allowlist has ≤3 entries
4. **Forbidden packages** — scans lockfile for banned dependencies
5. **Tree size** — ensures transitive tree ≤300 (excl. Playwright)

## Contact

For responsible disclosure of supply chain issues: see project repository security policy.

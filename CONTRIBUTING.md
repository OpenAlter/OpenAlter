# Contributing to OpenAlter

Thank you for your interest in contributing. This document explains
how to contribute effectively and what's required before your work
can be merged.

---

## Quickstart (fresh clone)

Prereqs: Node 20+, pnpm, Ollama, Docker (optional, for the scraper).

```bash
git clone git@github.com:OpenAlter/OpenAlter.git && cd OpenAlter
pnpm install
pnpm run build          # tsc (backend) + Vite (dashboard)
pnpm test               # self-contained; no external services needed
ollama pull llama3.2:3b llama3.1:8b nomic-embed-text
pnpm run setup          # copies operator.yaml.example → config/operator.yaml
pnpm start              # http://127.0.0.1:3847 → redirects to /onboarding
```

### MASTER_KEY management

OpenAlter encrypts operator credentials at rest with AES-256-GCM. The
master key is managed by `MasterKeyProvider`, which uses your OS keychain
by default:

- **macOS:** Keychain Access
- **Windows:** Credential Manager
- **Linux:** libsecret (GNOME Keyring / KWallet)

No manual key handling is required for normal use — on first run the
provider generates and stores the key in the keychain automatically.

For CI or dev environments without a keychain available, override via an
environment variable:

```bash
# Dev/CI only — persist in .env (gitignored)
echo "MASTER_KEY=$(openssl rand -hex 32)" >> .env
```

**Losing `MASTER_KEY` makes existing encrypted credentials unrecoverable.**
In production, rely on the keychain path. Do not mix env-var and keychain
modes on the same machine.

---

## Before you start

1. Read the [Code of Conduct](CODE_OF_CONDUCT.md). It applies to all
   project spaces — GitHub, chat, issues, PRs, events.
2. For non-trivial changes (new features, architecture changes, public
   API changes), **open a GitHub Discussion first** to align on approach
   before writing code. Small bug fixes and documentation improvements
   can go directly to a pull request.
3. Check existing issues and PRs — your idea may already be in progress.
4. If your change touches security-sensitive code (scrapers, credential
   handling, output filters, the Trust Graph), expect closer review and
   possibly a security sign-off.

---

## Contributor License Agreement (CLA)

OpenAlter requires every contributor to accept a CLA before their
contributions can be merged. This protects you, the project, and
everyone who uses OpenAlter.

- **Individuals** sign the [Individual CLA (ICLA)](ICLA.md).
- **Contributing on behalf of a company?** Your employer signs the
  [Corporate CLA (CCLA)](CCLA.md) and lists authorized contributors
  on Schedule A.

Signing is automated via our CLA assistant bot. The first time you
open a pull request, the bot will comment with a link to accept the
CLA via GitHub OAuth — takes about 30 seconds.

### What the CLA does

- You **keep ownership** of your contributions. You don't transfer
  copyright; you grant a license.
- You grant OpenAlter a **broad license** to use and sublicense your
  work, including the right to relicense the project in the future
  if the community and stewards decide that's necessary.
- You include a **patent grant** equivalent to Apache License 2.0
  Section 3, with automatic termination if you initiate patent
  litigation against the project.
- You **confirm the work is yours** to contribute, or that you have
  the necessary permissions.

### Why we use a CLA rather than just a DCO

- We want to preserve the option to relicense the project in the
  future (for example, to respond to cloud forks or changes in the
  legal landscape). A DCO does not give us that option.
- Enterprise contributors' legal teams generally prefer a CLA for
  clarity.
- It is standard for open-source projects of our scope and ambition
  (Apache Software Foundation, Kubernetes, Go, TensorFlow, and many
  others all use CLAs).

We understand this is an extra step. Read the full ICLA and CCLA before
signing.

---

## Developer Certificate of Origin (DCO)

In addition to the CLA, **every commit must include a DCO sign-off**.
The DCO is a one-line attestation in the commit message that you wrote
the code (or otherwise have the right to contribute it) under the
project's license.

Add `-s` to every commit:

```bash
git commit -s -m "Your commit message"
```

This adds a `Signed-off-by: Your Name <your@email>` trailer to the
commit. PRs with unsigned commits will fail CI until fixed.

Full DCO text: <https://developercertificate.org/>

---

## Development workflow

### 1. Fork and branch

Create a fork of the repository and work on a branch with a descriptive
name:

- `fix/<short-description>` — bug fixes
- `feat/<short-description>` — new features
- `docs/<short-description>` — documentation
- `refactor/<short-description>` — refactors with no behavior change
- `test/<short-description>` — test-only changes

### 2. Make your changes

- Follow the existing code style. If in doubt, match the surrounding
  code.
- **Add tests** for new behavior. Bug fixes should include a regression
  test.
- **Update documentation** when changing user-facing behavior.
- **Keep commits small and focused.** A good commit does one thing and
  can be reviewed and reverted independently.
- **Don't reformat unrelated code** in the same PR — it makes review
  harder.

### 3. Test locally

```bash
pnpm test               # backend vitest run (~1700 tests)
pnpm run test:watch     # watch mode
pnpm run build          # typecheck + dashboard build
```

All tests must pass and CI must be green before a PR is reviewed.

### 4. Commit with DCO sign-off

```bash
git commit -s -m "fix(scraper): handle rate-limit responses gracefully"
```

### 5. Open a pull request

- Fill in the PR template honestly and completely.
- Link related issues using `Closes #123` or `Refs #123`.
- Expect a first review within a best-effort timeframe — we are a small
  team; patience appreciated.
- Be prepared to iterate. Reviewers may ask for changes.

---

## Commit message style

We follow a simplified conventional-commits format:

```
<type>(<scope>): <short summary in imperative mood, lowercase>

<optional body — what and why, not how>

<optional footers — "Closes #123", "Refs #456">

Signed-off-by: Your Name <your@email>
```

**Types:** `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `perf`, `ci`, `build`.

**Subject line under 72 chars.** Body explains *why*, not *what*.
**No Co-Authored-By or "Generated with" trailers.**

**Example:**

```
fix(scraper): handle Twitter rate limits gracefully

Previously the scraper would crash on 429 responses. Now it backs off
exponentially up to 5 minutes before retrying, and records the event
in the cycle history.

Closes #47

Signed-off-by: Jane Doe <jane@example.com>
```

---

### What reviewers look for

- Test coverage for new behavior (we're strict — mock at the module
  boundary, not inside DB calls).
- No scope creep. A bug fix should fix the bug; refactoring belongs in
  a separate PR.
- Error handling only where it actually matters (system boundaries, not
  internal code paths).
- No dead code, no speculative abstractions.

---

## Reporting bugs

Use GitHub Issues with the bug report template. A good bug report
includes:

- **Expected behavior** — what you thought would happen
- **Actual behavior** — what actually happened
- **Reproduction steps** — ideally a minimal case
- **Environment** — OS, Docker version, OpenAlter version, relevant
  model versions
- **Logs** — sanitized; remove any personal data, credentials, or
  tokens before sharing
- **Workaround** — if you found one

---

## Reporting security vulnerabilities

**Do not open a public issue for security problems.** Unverified
security issues in public issues can be exploited before a fix is
available.

See [`SECURITY.md`](SECURITY.md) for the private disclosure process
and our response timeline.

---

## Documentation contributions

Documentation is as important as code. Typos, clarifications,
examples, translations, and architecture explanations are all
welcome. The same workflow and DCO/CLA rules apply, but reviews of
doc-only changes are usually faster.

---

## Working with AI assistance

Many contributors use AI coding assistants today. That is fine, with
caveats:

- **You are responsible for every line you submit.** Review AI-generated
  code as carefully as you would review your own. Don't merge what you
  don't understand.
- **AI-generated code is still a Contribution under the CLA and DCO.**
  By signing the CLA and adding `Signed-off-by`, you are attesting that
  you have the right to contribute this code under the project's
  license. Don't submit AI-generated code verbatim from sources with
  unclear licensing.
- **Secrets and credentials must never be pasted into AI tools** that
  transmit them to remote services. Local AI assistants are fine.

---

## Review criteria

Maintainers review PRs against these criteria, roughly in order:

1. **Correctness** — does it do what it says, with tests?
2. **Safety** — no regressions in security, privacy, or data integrity?
3. **Maintainability** — is the code readable and reasonable to own?
4. **Scope discipline** — is the change focused, or does it sprawl?
5. **Consistency** — does it fit the existing patterns?

Disagreement with a review is legitimate — we reach decisions through
discussion, not deference.

---

## Project governance

OpenAlter is currently stewarded by YDEAL MEDIA GROUP s.r.o. and its
core maintainers. As the community grows, governance will formalize.

Major architectural decisions are documented as ADRs (Architecture
Decision Records) in `docs/adr/`.

---

## License

By contributing to OpenAlter, you agree that your contributions will
be licensed under the [Apache License 2.0](LICENSE) and the terms of
the applicable CLA.

---

## Questions?

| Topic | Where |
|---|---|
| General project questions | GitHub Discussions |
| Security | See [`SECURITY.md`](SECURITY.md) |
| Trademark | See [`TRADEMARK.md`](TRADEMARK.md) |

Thank you for contributing to OpenAlter.

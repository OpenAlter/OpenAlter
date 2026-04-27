# Security Policy

## Reporting a vulnerability

**Please do not open a public GitHub issue for security bugs.**

Email disclosures to: **security@openalter.md**

What to include:

- A description of the issue and its impact.
- Steps to reproduce (or a proof-of-concept if available).
- Affected version (commit hash is fine).
- Your name/handle if you'd like credit in the disclosure.

We'll acknowledge within 48 hours and aim to issue a patch within 30 days
for confirmed vulnerabilities. Embargoed disclosure timeline is 90 days
from first contact.

## Scope

In scope:

- The OpenAlter backend (`src/`).
- The scraper container (`scraper/`).
- The dashboard (`dashboard/`).
- Credential storage and IPC bridge.
- Docker deployment manifests.

Out of scope:

- Vulnerabilities in upstream dependencies unless they are exploitable
  through OpenAlter's specific configuration (report those upstream first).
- Social-engineering attacks against maintainers.
- DoS through extreme Ollama model loads — this is inherent to local LLM
  deployment.

## Supported versions

Only the latest tagged release receives security patches. Users running
`main` should update regularly.

## Preferred Languages

English.

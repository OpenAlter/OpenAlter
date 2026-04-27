# Audit Exceptions

_Last updated: 2026-03-19_

CVEs listed here have been reviewed and determined not to affect OpenAlter.
Each exception MUST have specific reasoning — "low risk" is not acceptable.

| CVE | Package | Severity | Why not affected | Added | Next review |
|-----|---------|----------|-----------------|-------|-------------|

_(No exceptions currently. This is expected for a well-maintained project.)_

## Process for Adding Exceptions

1. Verify CVE appears in `pnpm audit` output
2. Read the full CVE description and identify the affected API/function
3. Confirm OpenAlter does NOT use the affected API (with code evidence)
4. Add entry to the table above with:
   - Specific reasoning (e.g., "OpenAlter does not use X middleware for Y purpose")
   - Date added
   - Next review date (max 90 days from addition)
5. Add CVE to `pnpm.auditConfig.ignoreCves` in `package.json` with comment
6. Commit both this file and package.json in the same PR

## Review Schedule

All exceptions are reviewed every 90 days or when the affected package is updated, whichever comes first. If an exception is no longer valid (e.g., OpenAlter now uses the affected API), remove it and fix the vulnerability.

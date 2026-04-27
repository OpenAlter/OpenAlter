# Dependency Update Runbook

_Last updated: 2026-03-19_

## Weekly Security Scan (Manual)

Run every Monday (or after any security advisory notification):

```bash
# 1. Check for available updates
pnpm outdated

# 2. Check for known vulnerabilities
pnpm audit

# 3. Check if existing overrides are still needed
# Look for pnpm.overrides in package.json — if maintainer released fix, remove override
jq '.pnpm.overrides // "none"' package.json

# 4. Run CI security checks
bash scripts/ci/security-audit.sh
```

## Update Decision Matrix

| Update type | When to apply | Review level | Test requirement |
|------------|---------------|-------------|-----------------|
| Patch (x.y.Z) with security fix | Within 24 hours | Standard: changelog + lockfile diff | Full test suite |
| Patch (x.y.Z) without security fix | Monthly update wave | Light: changelog scan | Full test suite |
| Minor (x.Y.0) | Only if needed (new feature/fix we need) | Full: changelog + API changes + tree diff | Full test suite |
| Major (X.0.0) | Only if necessary (deprecation/breaking security fix) | Full: changelog + migration guide + tree audit | Full test suite + manual verification |

## Step-by-Step Update Process

For each package to update:

### 1. Read the changelog

```bash
# Check what changed
npm info <package> versions
npm diff <package>@<current> <package>@<new>
```

### 2. Check maintainer stability

```bash
npm info <package> maintainers
# Compare with known maintainers from supply-chain.md
# If maintainer CHANGED → RED FLAG → manual code review of new version
```

### 3. Check transitive impact

```bash
# Before update: snapshot current tree
pnpm ls --depth=Infinity > /tmp/tree-before.txt

# Apply update
pnpm update <package>@<version> --no-frozen-lockfile

# After update: compare trees
pnpm ls --depth=Infinity > /tmp/tree-after.txt
diff /tmp/tree-before.txt /tmp/tree-after.txt
```

### 4. Run full verification

```bash
npm test                           # All tests pass
npm run build                      # Build succeeds
bash scripts/ci/security-audit.sh  # Security checks pass
```

### 5. Review lockfile diff

```bash
git diff pnpm-lock.yaml | head -100
# Check: number of added/removed packages reasonable?
# Check: no unexpected new packages (typosquatting)?
# Check: no version downgrades?
```

### 6. Commit

```bash
git add package.json pnpm-lock.yaml
git commit -m "deps: update <package> to <version> — <reason>"
```

## Managing pnpm.overrides

Overrides force a specific version of a transitive dependency. Rules:

1. Every override MUST have a comment with CVE number and review date
2. Review date is max 30 days from addition
3. When maintainer releases fix → REMOVE the override
4. Override must NEVER downgrade — only upgrade to fixed version
5. After adding/removing override → run full test suite

```json
{
  "pnpm": {
    "overrides": {
      "semver@<7.5.4": "7.5.4"
    }
  }
}
```

## Maintainer Change Detection

When updating any dependency, check if maintainers changed:

```bash
npm info <package> maintainers
```

If a maintainer was added or the sole maintainer changed:
1. **STOP the update**
2. Check the new maintainer's npm profile and GitHub activity
3. Review the diff of the new version for suspicious code
4. If uncertain, pin the old version and create a tracking issue

This detects the "event-stream" attack pattern where a legitimate maintainer transfers ownership to an attacker.

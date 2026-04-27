#!/bin/bash

# SPDX-FileCopyrightText: 2026 The OpenAlter Authors
#
# SPDX-License-Identifier: Apache-2.0

set -euo pipefail

echo "╔══════════════════════════════════════╗"
echo "║   Supply Chain Security Audit        ║"
echo "╚══════════════════════════════════════╝"

ERRORS=0

# 1. pnpm audit (high/critical = fail)
echo ""
echo "[1/5] Running pnpm audit..."
if ! pnpm audit --audit-level=high 2>/dev/null; then
  echo "❌ FAIL: High/critical vulnerabilities found"
  ERRORS=$((ERRORS + 1))
else
  echo "✓ No high/critical vulnerabilities"
fi

# 2. Forbidden lockfiles
echo ""
echo "[2/5] Checking for forbidden lockfiles..."
if [ -f "package-lock.json" ] || [ -f "yarn.lock" ]; then
  echo "❌ FAIL: Found package-lock.json or yarn.lock. Use pnpm exclusively."
  ERRORS=$((ERRORS + 1))
else
  echo "✓ No forbidden lockfiles"
fi

# 3. onlyBuiltDependencies check
echo ""
echo "[3/5] Verifying onlyBuiltDependencies..."
ALLOWED=$(node -e "const p=require('./package.json'); console.log(JSON.stringify(p.pnpm?.onlyBuiltDependencies||[]))")
echo "  Allowed: $ALLOWED"
ALLOWED_COUNT=$(echo "$ALLOWED" | node -e "const d=require('fs').readFileSync('/dev/stdin','utf8'); console.log(JSON.parse(d).length)")
if [ "$ALLOWED_COUNT" -gt 3 ]; then
  echo "❌ FAIL: Too many packages in onlyBuiltDependencies ($ALLOWED_COUNT)"
  ERRORS=$((ERRORS + 1))
else
  echo "✓ onlyBuiltDependencies whitelist OK"
fi

# 4. Forbidden packages
echo ""
echo "[4/5] Scanning for forbidden packages..."
FORBIDDEN_FOUND=0
for pkg in lodash underscore ramda axios node-fetch cross-fetch isomorphic-fetch moment ollama; do
  if node -e "
    const fs = require('fs');
    const lockfile = fs.readFileSync('pnpm-lock.yaml', 'utf8');
    if (lockfile.includes('/$pkg/') || lockfile.includes('${pkg}@')) {
      process.exit(1);
    }
  " 2>/dev/null; then
    : # not found, OK
  else
    echo "❌ FOUND: $pkg"
    FORBIDDEN_FOUND=1
  fi
done
if [ "$FORBIDDEN_FOUND" -eq 1 ]; then
  echo "❌ FAIL: Forbidden packages found in dependency tree"
  ERRORS=$((ERRORS + 1))
else
  echo "✓ No forbidden packages"
fi

# 5. Tree size check (rough estimate from lockfile)
echo ""
echo "[5/5] Checking dependency tree size..."
TREE_SIZE=$(grep -c "resolution:" pnpm-lock.yaml 2>/dev/null || true)
TREE_SIZE=$(echo "$TREE_SIZE" | tr -d '[:space:]')
TREE_SIZE=${TREE_SIZE:-0}
# Subtract approximate Playwright packages
PLAYWRIGHT_COUNT=$(grep -c "playwright" pnpm-lock.yaml 2>/dev/null || true)
PLAYWRIGHT_COUNT=$(echo "$PLAYWRIGHT_COUNT" | tr -d '[:space:]')
PLAYWRIGHT_COUNT=${PLAYWRIGHT_COUNT:-0}
ADJUSTED=$((TREE_SIZE - PLAYWRIGHT_COUNT))
echo "  Tree size (total resolutions): $TREE_SIZE"
echo "  Playwright-related: $PLAYWRIGHT_COUNT"
echo "  Adjusted: $ADJUSTED"
if [ "$ADJUSTED" -gt 300 ]; then
  echo "❌ FAIL: Transitive tree exceeds 300 packages ($ADJUSTED)"
  ERRORS=$((ERRORS + 1))
else
  echo "✓ Tree size within limit"
fi

echo ""
echo "════════════════════════════════════════"
if [ "$ERRORS" -gt 0 ]; then
  echo "❌ $ERRORS check(s) FAILED"
  exit 1
else
  echo "✓ All supply chain security checks passed"
  exit 0
fi

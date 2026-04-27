#!/bin/bash

# SPDX-FileCopyrightText: 2026 The OpenAlter Authors
#
# SPDX-License-Identifier: Apache-2.0

# Install git hooks for supply chain security
# Run: bash scripts/setup-hooks.sh
# Also runs automatically via `pnpm install` (prepare script)

set -euo pipefail

# Find git root
GIT_ROOT=$(git rev-parse --show-toplevel 2>/dev/null || true)

if [ -z "$GIT_ROOT" ]; then
  echo "⚠  Not a git repository — skipping hook setup"
  exit 0
fi

HOOK_DIR="$GIT_ROOT/.git/hooks"

cat > "$HOOK_DIR/pre-commit" << 'EOF'
#!/bin/bash
# Supply Chain Security — dependency change warning
# Installed by scripts/setup-hooks.sh

if git diff --cached --name-only | grep -q "package.json"; then
  DEPS_CHANGED=$(git diff --cached package.json | grep -E '^\+.*"[^"]+":' | grep -v '"version"' | grep -v '"name"' | grep -v '"pnpm"' || true)

  if [ -n "$DEPS_CHANGED" ]; then
    echo ""
    echo "⚠️  package.json dependencies modified."
    echo "   Checklist:"
    echo "   □ New dependency justified in docs/security/supply-chain.md"
    echo "   □ pnpm-lock.yaml updated and staged"
    echo "   □ Tree size ≤300 (run: pnpm ls --depth=Infinity | grep -v playwright | wc -l)"
    echo ""
  fi
fi
EOF

chmod +x "$HOOK_DIR/pre-commit"
echo "✓ Pre-commit hook installed at $HOOK_DIR/pre-commit"

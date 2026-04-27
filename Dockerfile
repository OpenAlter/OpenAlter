# ═══════════════════════════════════════════════════════════
# OpenAlter — Dockerfile
# ═══════════════════════════════════════════════════════════
#
# Build: npm run build && docker build -t openalter .
# Run:   docker compose up -d
#
# Expects pre-compiled dist/ and dashboard/dist/ directories.
# ─────────────────────────────────────────────────────────

FROM node:20-alpine

WORKDIR /app

# Install dumb-init for proper PID 1 signal forwarding
# Install Docker CLI for spawning sibling containers (reauth, scraper)
RUN apk add --no-cache dumb-init docker-cli

# Enable pnpm via corepack (workspace root + dashboard)
RUN corepack enable && corepack prepare pnpm@latest --activate

# Copy package files for dependency install
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY dashboard/package.json ./dashboard/

# Install production dependencies only (covers root + dashboard via workspace)
RUN pnpm install --prod --frozen-lockfile

# Copy compiled output (must run `npm run build` before docker build)
COPY dist/ ./dist/
COPY dashboard/dist/ ./dashboard/dist/

# Create data directory for SQLite DB + credentials + scraper data
RUN mkdir -p /app/data /app/data/incoming /app/data/processed

# Create config directory (operator.yaml mounted at runtime)
RUN mkdir -p /app/config

EXPOSE 3000

ENV NODE_ENV=production

# dumb-init ensures SIGTERM is properly forwarded for graceful shutdown
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/main.js"]

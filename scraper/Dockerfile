FROM mcr.microsoft.com/playwright:v1.52.0-noble

# System deps: VNC + noVNC + fonts for proper text rendering
RUN apt-get update && apt-get install -y --no-install-recommends \
    tigervnc-standalone-server \
    novnc \
    websockify \
    fonts-liberation \
    fonts-noto-core \
    fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*

# Reuse pwuser (UID/GID 1000) shipped with the Playwright base image.
# Trust boundary SI-10 requires user 1000:1000 (numeric) — pwuser satisfies this.

WORKDIR /app

# Copy package files + install production deps only
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npx playwright install chromium

# Copy built dist + scripts
COPY dist/ ./dist/
COPY scripts/ ./scripts/
RUN chmod +x scripts/*.sh

# Set ownership to pwuser (UID 1000)
RUN chown -R pwuser:pwuser /app

# Run as non-root
USER pwuser

# Default: scraping mode
ENTRYPOINT ["/bin/bash"]
CMD ["scripts/run-worker.sh"]

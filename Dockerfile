# One image for Render and Cloud Run. Both hosts set PORT; the app reads it (default 8080).
# Table data lives in DuckDB files under DATA_DIR (mount a persistent disk there), and servers
# are served from memory, so run exactly one instance.
FROM node:24-slim

ENV NODE_ENV=production
ENV DATA_DIR=/var/data
WORKDIR /app

# Production dependencies only; install scripts are not run. DuckDB's Linux binding comes from
# the lockfile as a prebuilt optional dependency.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# App code stays owned by root, so the running user cannot change it.
COPY src ./src
COPY public ./public

# The data folder is the only place the app writes; a mounted disk replaces it at run time.
RUN mkdir -p /var/data && chown node:node /var/data

USER node
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 8080}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "src/server.js"]

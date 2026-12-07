# One image for Render and Cloud Run. Both hosts set PORT; the app reads it (default 8080).
# Data lives in memory, so run exactly one instance.
FROM node:24-slim

ENV NODE_ENV=production
WORKDIR /app

# Production dependencies only; install scripts are not run.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# App code stays owned by root, so the running user cannot change it.
COPY src ./src
COPY public ./public

USER node
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 8080}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "src/server.js"]

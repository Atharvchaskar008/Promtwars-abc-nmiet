import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createLimiter, keyByUser } from './access/ratelimit.js';
import { createConfigurator } from './ai/configure.js';
import { createGemini } from './ai/gemini.js';
import { createPlanner } from './ai/plan.js';
import { createFirebaseVerifier } from './auth/firebase.js';
import { requireUser } from './auth/require-user.js';
import { loadConfig } from './config.js';
import { openCors } from './cors.js';
import { errorHandler, notFoundHandler } from './errors.js';
import { createLogger, requestLogger } from './logger.js';
import { mcpRouter } from './mcp/route.js';
import { authorizeRouter } from './oauth/authorize.js';
import { metadataRouter } from './oauth/metadata.js';
import { registerRouter } from './oauth/register.js';
import { revokeRouter } from './oauth/revoke.js';
import { tokenRouter } from './oauth/token.js';
import { securityHeaders } from './security.js';
import { auditRouter } from './routes/audit.js';
import { configureRouter } from './routes/configure.js';
import { configRouter } from './routes/config.js';
import { changesRouter } from './routes/changes.js';
import { connectionsRouter } from './routes/connections.js';
import { demosRouter } from './routes/demos.js';
import { healthRouter } from './routes/health.js';
import { keysRouter } from './routes/keys.js';
import { meRouter } from './routes/me.js';
import { planRouter } from './routes/plan.js';
import { membersRouter } from './routes/members.js';
import { publishRouter } from './routes/publish.js';
import { serversRouter } from './routes/servers.js';
import { settingsRouter } from './routes/settings.js';
import { testToolsRouter } from './routes/test-tools.js';
import { uploadsRouter } from './routes/uploads.js';
import { createMemoryStore } from './store/memory-store.js';
import { createUploadStore } from './store/uploads.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

/** The real clock; tests inject a fixed one. */
export const systemClock = Object.freeze({ now: () => Date.now() });

/** Data bytes held by live servers: one person's and everyone's. */
export const dataUsage = (store) => (owner) => {
  let mine = 0;
  let all = 0;
  for (const server of store.list()) {
    const bytes = server.dataBytes ?? 0;
    all += bytes;
    if (server.ownerUid === owner.uid) mine += bytes;
  }
  return { mine, all };
};

/** Where unfinished uploads go: next to the table data, else the system temp folder. */
export const uploadsDir = (config) =>
  config.engine?.dataDir
    ? join(config.engine.dataDir, '_uploads')
    : join(tmpdir(), 'agentcraft-uploads');

/**
 * What a start-up log line says about this instance: settings and counts only, no secrets.
 * @param {object} config loaded config
 * @param {number} demos number of demo servers ready
 */
export const startupSummary = (config, demos) => ({
  port: config.port,
  baseUrl: config.publicBaseUrl,
  engine: 'duckdb',
  database: Boolean(config.databaseUrl),
  dataDir: Boolean(config.engine?.dataDir),
  demos,
  // Whether AI plans are on, and with which model: the key itself is never logged.
  gemini: Boolean(config.gemini?.apiKey),
  geminiModel: config.gemini?.model ?? null,
  // First 3 characters and the length only: shows a pasted key with quotes or extra text.
  geminiKey: config.gemini?.apiKey
    ? `${config.gemini.apiKey.slice(0, 3)}… (${config.gemini.apiKey.length} chars)`
    : null,
  maxTableBytes: config.limits.maxTableBytes,
  maxRows: config.limits.maxRows,
});

/**
 * Builds the Express application. Every external dependency is injected so tests stay offline
 * and deterministic.
 * @param {object} [deps]
 * @param {object} [deps.config] result of loadConfig()
 * @param {object} [deps.logger] structured logger
 * @param {{ now(): number }} [deps.clock]
 * @param {object} [deps.store] server store (an empty in-memory store by default)
 * @param {object} [deps.uploads] chunked upload store (default: files under DATA_DIR or temp)
 * @param {((idToken: string) => Promise<object>) | null} [deps.verifyIdToken] Firebase verifier
 * @param {Function} [deps.fetchImpl] fetcher for client metadata documents (default: guarded HTTPS)
 * @param {Function} [deps.resolveDns] DNS resolver for the SSRF guard (default: system)
 * @param {object | null} [deps.gemini] Gemini JSON client (default: from config; null without a key)
 * @param {Function} [deps.plan] natural-language configurator (default: Gemini with template fallback)
 * @param {Function} [deps.configure] follow-up setting configurator (default: Gemini with rules fallback)
 * @returns {import('express').Express}
 */
export function createApp(deps = {}) {
  const config = deps.config ?? loadConfig();
  const logger = deps.logger ?? createLogger();
  const clock = deps.clock ?? systemClock;
  const store = deps.store ?? createMemoryStore({ clock });
  const uploads =
    deps.uploads ??
    createUploadStore({
      dir: uploadsDir(config),
      limits: config.limits,
      clock,
      logger,
      usage: dataUsage(store),
    });
  const verifyIdToken =
    deps.verifyIdToken === undefined ? createFirebaseVerifier(config) : deps.verifyIdToken;
  const gemini = deps.gemini === undefined ? createGemini(config.gemini) : deps.gemini;
  const plan = deps.plan ?? createPlanner({ gemini, clock, logger });
  const configure = deps.configure ?? createConfigurator({ gemini, clock, logger });
  const { rateLimits } = config;
  // Signed-in routes: verify the Firebase token, then limit per person.
  const signedIn = requireUser(verifyIdToken);
  const auth = [signedIn, createLimiter(rateLimits.api, { key: keyByUser })];
  const startedAt = clock.now();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.locals.config = config;
  app.locals.store = store;
  app.locals.uploads = uploads;

  app.use(securityHeaders(config));
  app.use(requestLogger(logger));

  const { bodyLimits } = config;
  // Chunks are raw bytes with their own per-person limits; mounted before every JSON parser.
  app.use(uploadsRouter({ uploads, config, logger, signedIn }));
  app.use('/mcp', openCors, express.json({ limit: bodyLimits.mcp }));
  app.use(
    '/oauth',
    express.json({ limit: bodyLimits.oauth }),
    express.urlencoded({ extended: false, limit: bodyLimits.oauth }),
  );
  const uploadJson = express.json({ limit: bodyLimits.upload });
  app.use('/api/servers', (req, res, next) =>
    req.method === 'POST' && req.path === '/' ? uploadJson(req, res, next) : next(),
  );
  app.use(express.json({ limit: bodyLimits.default }));

  app.use(healthRouter({ store, startedAt, clock, gemini }));
  app.use('/api', createLimiter(rateLimits.publicApi));
  app.use(configRouter({ config }));
  app.use(meRouter({ store, limits: config.limits, auth }));
  app.use(serversRouter({ store, uploads, config, clock, logger, auth }));
  app.use(membersRouter({ store, clock, auth, limits: config.limits }));
  app.use(keysRouter({ store, clock, auth, config }));
  app.use(settingsRouter({ store, clock, auth, config }));
  app.use(configureRouter({ store, config, logger, auth, configure }));
  app.use(testToolsRouter({ store, config, clock, auth }));
  app.use(changesRouter({ store, clock, auth }));
  app.use(publishRouter({ store, config, auth }));
  app.use(planRouter({ config, plan }));
  app.use(connectionsRouter({ store, clock, auth }));
  app.use(auditRouter({ store, auth }));
  app.use(demosRouter({ store, config, clock }));
  app.use(metadataRouter({ store, config, features: { clientMetadataDocuments: true } }));
  app.use(registerRouter({ store, config, clock }));
  app.use(
    authorizeRouter({
      store,
      config,
      clock,
      verifyIdToken,
      fetchImpl: deps.fetchImpl,
      resolveDns: deps.resolveDns,
    }),
  );
  app.use(tokenRouter({ store, config, clock }));
  app.use(revokeRouter({ store, config, clock }));
  app.use(mcpRouter({ store, config, clock, logger }));

  // Browsers ask for /favicon.ico on every page, including ones that don't link the icon.
  app.get('/favicon.ico', (_req, res) => res.redirect(301, '/favicon.svg'));
  app.use(
    express.static(PUBLIC_DIR, {
      maxAge: '10m',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );

  app.use(notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}

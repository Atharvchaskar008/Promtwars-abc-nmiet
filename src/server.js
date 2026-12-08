import { createApp, dataUsage, systemClock, uploadsDir } from './app.js';
import { loadConfig } from './config.js';
import { createDataEngine } from './engine/duckdb.js';
import { createLogger } from './logger.js';
import { startControlPlane } from './store/control-plane.js';
import { createMemoryStore, seedDemoServers } from './store/memory-store.js';
import { createUploadStore } from './store/uploads.js';

const config = loadConfig();
const logger = createLogger();
if (config.pepperIsEphemeral) {
  logger.warn('KEY_PEPPER is not set; using a random value, so keys reset on restart');
}

const engine = createDataEngine({ ...config.engine, logger });
let controlPlane = null;
const store = createMemoryStore({
  clock: systemClock,
  engine,
  logger,
  onRemove: (id) => controlPlane?.forget(id),
});
const demos = await seedDemoServers(store, { clock: systemClock });
logger.info('demo servers ready', { ids: demos.map((s) => s.id) });
if (config.databaseUrl) {
  controlPlane = await startControlPlane({ url: config.databaseUrl, store, engine, logger });
} else {
  logger.info('DATABASE_URL is not set; servers live in memory until the next restart');
}

const uploads = createUploadStore({
  dir: uploadsDir(config),
  limits: config.limits,
  clock: systemClock,
  logger,
  usage: dataUsage(store),
});
await uploads.sweep();
uploads.start();
const app = createApp({ config, logger, store, uploads });
const server = app.listen(config.port, () => {
  logger.info('AgentCraft listening', { port: config.port, baseUrl: config.publicBaseUrl });
});

const shutdown = () => {
  logger.info('shutting down');
  uploads.stop();
  server.close(async () => {
    try {
      await controlPlane?.stop();
    } catch (error) {
      logger.warn('could not save servers on shutdown', { error: error.message });
    }
    await engine.close().catch(() => {});
    process.exit(0);
  });
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

import { createApp, systemClock } from './app.js';
import { loadConfig } from './config.js';
import { createDataEngine } from './engine/duckdb.js';
import { createLogger } from './logger.js';
import { createMemoryStore, seedDemoServers } from './store/memory-store.js';

const config = loadConfig();
const logger = createLogger();
if (config.pepperIsEphemeral) {
  logger.warn('KEY_PEPPER is not set; using a random value, so keys reset on restart');
}

const engine = createDataEngine({ ...config.engine, logger });
const store = createMemoryStore({ clock: systemClock, engine, logger });
const demos = await seedDemoServers(store, { clock: systemClock });
logger.info('demo servers ready', { ids: demos.map((s) => s.id) });

const app = createApp({ config, logger, store });
const server = app.listen(config.port, () => {
  logger.info('AgentCraft listening', { port: config.port, baseUrl: config.publicBaseUrl });
});

const shutdown = () => {
  logger.info('shutting down');
  server.close(() => {
    engine.close().finally(() => process.exit(0));
  });
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

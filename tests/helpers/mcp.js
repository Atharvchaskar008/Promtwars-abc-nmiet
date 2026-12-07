import { once } from 'node:events';
import { createServer } from 'node:http';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

/**
 * Starts an app on an ephemeral loopback port.
 * @param {import('express').Express} app
 * @returns {Promise<{ base: string, close: () => Promise<void> }>}
 */
export async function listen(app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * Connects an MCP client to a URL, optionally with a bearer credential.
 * @param {string} url
 * @param {string} [token]
 * @returns {Promise<Client>}
 */
export async function connectMcp(url, token) {
  const client = new Client({ name: 'agentcraft-tests', version: '1.0.0' });
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
  );
  return client;
}

/**
 * Starts a loopback server first and builds the app once its address is known, so the app's
 * public base URL (used in OAuth metadata and resource checks) is the real address.
 * @param {(baseUrl: string) => import('express').Express} makeApp
 * @returns {Promise<{ base: string, app: import('express').Express, close: () => Promise<void> }>}
 */
export async function listenAt(makeApp) {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const app = makeApp(base);
  server.on('request', app);
  return {
    base,
    app,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

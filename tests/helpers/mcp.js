import { once } from 'node:events';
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

// Sends table files to AgentCraft in chunks and waits for the server build. Uses the signed-in
// person's ID token like the `api()` helper, but sends raw bytes and supports cancelling.
import { api, loadFirebase } from '/js/firebase-client.js';
import { buildLabel, chunkPlan, uploadLabel, withRetries } from '/js/lib/transfer.js';

const POLL_MS = 2000;

async function authHeaders() {
  const firebase = await loadFirebase();
  const user = firebase?.auth.currentUser;
  return user ? { Authorization: `Bearer ${await user.getIdToken()}` } : {};
}

/** One request with raw bytes or JSON; throws an Error carrying the server's message and status. */
async function send(path, { method, json, bytes, signal }) {
  const headers = { Accept: 'application/json', ...(await authHeaders()) };
  if (json !== undefined) headers['Content-Type'] = 'application/json';
  if (bytes !== undefined) headers['Content-Type'] = 'application/octet-stream';
  const response = await fetch(path, {
    method,
    headers,
    body: json !== undefined ? JSON.stringify(json) : bytes,
    signal,
  });
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const message = data?.error?.message ?? `Request failed (${response.status})`;
    throw Object.assign(new Error(message), { status: response.status });
  }
  return data;
}

const pause = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
      },
      { once: true },
    );
  });

/**
 * A cancellable transfer: uploads tables, then creates the server and waits until it is built.
 * `cancel()` stops it and deletes whatever was sent or created.
 * @param {{ onStatus: (text: string, fraction?: number) => void, onStep?: (step: string) => void }} hooks
 */
export function createTransfer({ onStatus, onStep = () => {} }) {
  const controller = new AbortController();
  const { signal } = controller;
  const uploads = [];
  let serverId = null;

  async function uploadTable(table) {
    const started = await send('/api/uploads', {
      method: 'POST',
      json: { name: table.fileName, size: table.bytes, kind: table.format },
      signal,
    });
    uploads.push(started.uploadId);
    onStatus(uploadLabel(table.fileName, 0, table.bytes), 0);
    for (const part of chunkPlan(table.bytes, started.chunkBytes)) {
      await withRetries(
        () =>
          send(`/api/uploads/${started.uploadId}/chunks/${part.index}`, {
            method: 'PUT',
            bytes: table.blob.slice(part.start, part.end),
            signal,
          }),
        { wait: (ms) => pause(ms, signal) },
      );
      onStatus(uploadLabel(table.fileName, part.end, table.bytes), part.end / table.bytes);
    }
    return started.uploadId;
  }

  async function waitForBuild(id) {
    for (;;) {
      const { blueprint } = await api(`/api/servers/${encodeURIComponent(id)}`);
      if (blueprint.status === 'ready') return blueprint;
      if (blueprint.status !== 'building') {
        throw new Error(blueprint.error ?? 'The server could not be built.');
      }
      onStep(blueprint.progress?.step ?? 'loading');
      onStatus(buildLabel(blueprint.progress));
      await pause(POLL_MS, signal);
    }
  }

  return {
    signal,

    /**
     * Uploads every table, creates the server from them and resolves to `{ server, blueprint }`
     * once it is ready.
     * @param {object[]} tables from `splitAttachmentsPayload`
     * @param {object} body the rest of the create request (name, purpose, goals, mode, documents)
     */
    async run(tables, body) {
      const ids = [];
      for (const table of tables) ids.push(await uploadTable(table));
      onStep('creating');
      const accepted = await api('/api/servers', {
        method: 'POST',
        body: {
          ...body,
          uploads: tables.map((t, i) => ({ uploadId: ids[i], name: t.name, audience: t.audience })),
        },
      });
      serverId = accepted.id;
      uploads.length = 0;
      const blueprint = await waitForBuild(accepted.id);
      return { server: { id: accepted.id, name: blueprint.name }, blueprint };
    },

    /** Stops the transfer and deletes the uploads (and the server, if it was created). */
    async cancel() {
      controller.abort();
      const leftovers = uploads.splice(0);
      await Promise.all(
        leftovers.map((id) => send(`/api/uploads/${id}`, { method: 'DELETE' }).catch(() => null)),
      );
      if (serverId) {
        await api(`/api/servers/${encodeURIComponent(serverId)}`, { method: 'DELETE' }).catch(
          () => null,
        );
      }
    },
  };
}

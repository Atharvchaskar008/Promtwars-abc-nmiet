// Chunked uploads of large table files. The browser announces a file, then sends it in fixed-size
// chunks in any order (retries are safe: each chunk is written at its own offset). A finished
// upload is claimed once by a server build, which reads the file from disk and then releases it.
import { randomBytes } from 'node:crypto';
import { mkdir, open, readdir, rm, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { errors } from '../errors.js';
import { stripBom } from '../ingest/csv.js';
import { datasetName } from '../ingest/names.js';
import { UPLOAD_ID } from './server-model.js';

const SNIFF_BYTES = 64 * 1024;
const MB = 1024 * 1024;

/** Human size for messages: "200 MB", "1 GB". */
export const sizeLabel = (bytes) =>
  bytes >= 1024 * MB
    ? `${Math.round((bytes / 1024 / MB) * 10) / 10} GB`
    : `${Math.round(bytes / MB)} MB`;

/** Free bytes on the disk that holds `dir` (its nearest existing parent). */
async function diskFreeBytes(dir) {
  await mkdir(dir, { recursive: true });
  const stats = await statfs(dir);
  return Number(stats.bavail) * Number(stats.bsize);
}

/**
 * Checks the first chunk of a file: text, not binary, and the start of a CSV header or JSON.
 * @param {Buffer} chunk
 * @param {'csv' | 'json'} kind
 */
export function sniffChunk(chunk, kind) {
  const head = chunk.subarray(0, SNIFF_BYTES);
  if (head.includes(0)) {
    throw errors.validation('The file looks binary. Upload a UTF-8 CSV or JSON file');
  }
  const text = stripBom(head.toString('utf8')).trimStart();
  if (kind === 'json') {
    if (!text.startsWith('[') && !text.startsWith('{')) {
      throw errors.validation(
        'The file does not start like JSON (an array or one object per line)',
      );
    }
    return;
  }
  const header = text.split(/\r?\n/, 1)[0].trim();
  if (!header) throw errors.validation('The file is empty');
}

/**
 * Creates the upload store.
 * @param {object} deps
 * @param {string} deps.dir folder for unfinished uploads (created on first use)
 * @param {object} deps.limits LIMITS from config
 * @param {{ now(): number }} deps.clock
 * @param {{ warn: Function, info?: Function }} [deps.logger]
 * @param {(owner: { uid: string }) => { mine: number, all: number }} [deps.usage] data bytes of live servers
 * @param {(dir: string) => Promise<number>} [deps.freeBytes] free disk space
 */
export function createUploadStore({
  dir,
  limits,
  clock,
  logger = null,
  usage = () => ({ mine: 0, all: 0 }),
  freeBytes = diskFreeBytes,
}) {
  /** uploadId -> { id, uid, name, kind, size, chunks, received: Set<number>, createdAt, path, claimed } */
  const uploads = new Map();
  let timer = null;

  const folderOf = (id) => join(dir, id);
  const pending = (uid) =>
    [...uploads.values()]
      .filter((u) => !u.claimed && (uid === undefined || u.uid === uid))
      .reduce((sum, u) => sum + u.size, 0);

  const own = (owner, id) => {
    const upload = UPLOAD_ID.test(String(id)) ? uploads.get(id) : null;
    if (!upload || upload.uid !== owner.uid) throw errors.notFound('Upload not found');
    if (upload.claimed) throw errors.conflict('This upload is already being used');
    return upload;
  };

  async function release(id) {
    uploads.delete(id);
    await rm(folderOf(id), { recursive: true, force: true }).catch((error) =>
      logger?.warn('could not remove upload', { uploadId: id, error: error.message }),
    );
  }

  async function sweep() {
    const now = clock.now();
    const stale = [...uploads.values()].filter(
      (u) => !u.claimed && now - u.createdAt > limits.uploadTtlMs,
    );
    await Promise.all(stale.map((u) => release(u.id)));
    const entries = await readdir(dir).catch(() => []);
    const orphans = entries.filter((name) => UPLOAD_ID.test(name) && !uploads.has(name));
    await Promise.all(orphans.map((name) => rm(folderOf(name), { recursive: true, force: true })));
    return stale.length + orphans.length;
  }

  return {
    /**
     * Announces a file. Checks name, size against the per-file, per-person and global caps,
     * and free disk, then reserves the file on disk.
     * @param {{ uid: string, isGuest?: boolean }} owner
     * @param {{ name: string, size: number, kind: 'csv' | 'json' }} file
     * @returns {Promise<{ uploadId: string, chunkBytes: number, chunks: number }>}
     */
    async init(owner, { name, size, kind }) {
      if (!datasetName(name)) {
        throw errors.validation(`File name "${name}" has no usable characters`);
      }
      const perFile = owner.isGuest ? limits.maxTableBytesGuest : limits.maxTableBytes;
      if (size > perFile) {
        throw errors.tooLarge(
          owner.isGuest
            ? `Guests can upload files up to ${sizeLabel(perFile)}. Sign in with Google for up to ${sizeLabel(limits.maxTableBytes)}.`
            : `Files can be up to ${sizeLabel(perFile)}`,
        );
      }
      const used = usage(owner);
      const cap = owner.isGuest ? limits.maxUploadBytesPerGuest : limits.maxUploadBytesPerUser;
      if (used.mine + pending(owner.uid) + size > cap) {
        throw errors.limitReached(
          `Your servers can hold ${sizeLabel(cap)} of data in all. Delete a server to upload more.`,
        );
      }
      if (used.all + pending() + size > limits.maxDataBytesGlobal) {
        throw errors.limitReached('The service is full right now. Try again later.');
      }
      if ((await freeBytes(dir)) < 2 * size) {
        throw errors.limitReached('Not enough disk space right now. Try a smaller file later.');
      }
      const id = randomBytes(16).toString('hex');
      const path = join(folderOf(id), 'data');
      await mkdir(folderOf(id), { recursive: true });
      const handle = await open(path, 'w');
      try {
        await handle.truncate(size);
      } finally {
        await handle.close();
      }
      const chunkBytes = limits.uploadChunkBytes;
      const chunks = Math.ceil(size / chunkBytes);
      uploads.set(id, {
        id,
        uid: owner.uid,
        name,
        kind,
        size,
        chunks,
        received: new Set(),
        createdAt: clock.now(),
        path,
        claimed: false,
      });
      return { uploadId: id, chunkBytes, chunks };
    },

    /**
     * Writes one chunk at its offset. Every chunk is `chunkBytes` long except the last.
     * @returns {Promise<{ received: number, chunks: number }>}
     */
    async writeChunk(owner, id, index, chunk) {
      const upload = own(owner, id);
      if (!Number.isInteger(index) || index < 0 || index >= upload.chunks) {
        throw errors.validation(`Chunk index must be 0 to ${upload.chunks - 1}`);
      }
      const start = index * limits.uploadChunkBytes;
      const expected = Math.min(limits.uploadChunkBytes, upload.size - start);
      if (chunk.length > expected) {
        throw errors.tooLarge(`Chunk ${index} must be ${expected} bytes`);
      }
      if (chunk.length < expected) {
        throw errors.validation(`Chunk ${index} must be ${expected} bytes, got ${chunk.length}`);
      }
      if (index === 0) sniffChunk(chunk, upload.kind);
      const handle = await open(upload.path, 'r+');
      try {
        await handle.write(chunk, 0, chunk.length, start);
      } finally {
        await handle.close();
      }
      upload.received.add(index);
      return { received: upload.received.size, chunks: upload.chunks };
    },

    /** Cancels an unfinished upload and deletes its file. */
    async cancel(owner, id) {
      own(owner, id);
      await release(id);
    },

    /**
     * Claims finished uploads for a server build. Each must belong to `owner` and have every
     * chunk. Claimed uploads are no longer swept or cancellable; release them after the build.
     * @returns {{ id: string, name: string, kind: 'csv' | 'json', size: number, path: string }[]}
     */
    claim(owner, ids) {
      const list = ids.map((id) => own(owner, id));
      if (new Set(ids).size !== ids.length) {
        throw errors.validation('The same upload is listed twice');
      }
      for (const upload of list) {
        if (upload.received.size !== upload.chunks) {
          throw errors.conflict(
            `"${upload.name}" is not fully uploaded (${upload.received.size} of ${upload.chunks} parts)`,
          );
        }
      }
      for (const upload of list) upload.claimed = true;
      return list.map(({ id, name, kind, size, path }) => ({ id, name, kind, size, path }));
    },

    /** Deletes uploads once their build is over. */
    async release(ids) {
      await Promise.all(ids.map(release));
    },

    /** Deletes unclaimed uploads older than `uploadTtlMs`, and leftover folders. */
    sweep,

    /** Bytes of unfinished uploads, for one person or everyone. */
    pendingBytes: pending,

    /** Starts the background sweeper. */
    start(intervalMs = 5 * 60_000) {
      timer ??= setInterval(() => {
        sweep().catch((error) => logger?.warn('upload sweep failed', { error: error.message }));
      }, intervalMs);
      timer.unref?.();
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

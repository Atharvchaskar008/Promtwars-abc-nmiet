import { AudiencesSchema, FieldLevelsSchema } from '../access/masking.js';
import { FIELD_LEVELS } from '../engine/fields.js';
import { looksLikeInjection } from '../engine/injection.js';
import { SettingsSchema } from '../store/settings.js';
import { AddMemberSchema } from '../store/team.js';
import { cleanList } from './sanitize.js';

/** Levels that hide a value; a table's primary key must stay readable. */
const MASKING_LEVELS = new Set(['restricted', 'hidden']);

/** True for a non-null object that is not an array. */
export const isPlainObject = (value) =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** True for any non-null object, arrays included (the shape older payloads were checked with). */
const isObject = (value) => Boolean(value) && typeof value === 'object';

/** `record` when it has at least one key, otherwise undefined. */
export const nonEmpty = (record) => (Object.keys(record).length ? record : undefined);

/** Drops undefined values, so a section left out of a proposal is absent rather than empty. */
export const compact = (record) =>
  Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));

/** The note shown when a proposal tries to mask a table's primary key. */
export const keyNote = (table, column) =>
  `Kept key column "${table}.${column}" visible (keys cannot be masked).`;

/** The note shown when a proposal makes a table without a primary key editable. */
export const noKeyNote = (table) => `"${table}" has no primary key column, so edits stay off.`;

/** True when `level` would mask the primary key of `dataset`. */
export const masksKey = (dataset, column, level) =>
  column === dataset.profile.primaryKey && MASKING_LEVELS.has(level);

function pickMode(mode) {
  if (mode === undefined || mode === 'private' || mode === 'public') return mode;
  throw new Error('Invalid mode');
}

function pickAudiences(server, audiences) {
  if (!isObject(audiences)) return undefined;
  const docIds = new Set(server.documents.map((d) => d.id));
  const keep = (entries, known) =>
    nonEmpty(Object.fromEntries(Object.entries(entries ?? {}).filter(([name]) => known(name))));
  const picked = compact({
    datasets: keep(audiences.datasets, (name) => server.datasets.has(name)),
    documents: keep(audiences.documents, (id) => docIds.has(id)),
  });
  if (!nonEmpty(picked)) return undefined;
  AudiencesSchema.parse(picked);
  return picked;
}

function pickTableFieldLevels(dataset, columns, skipped) {
  const known = new Set(dataset.profile.columns.map((c) => c.name));
  const kept = {};
  for (const [column, level] of Object.entries(columns)) {
    if (!known.has(column)) continue;
    if (!FIELD_LEVELS.includes(level)) throw new Error('Invalid field level');
    if (masksKey(dataset, column, level)) skipped.push(keyNote(dataset.name, column));
    else kept[column] = level;
  }
  return nonEmpty(kept);
}

function pickFieldLevels(server, fieldLevels, skipped) {
  if (!isObject(fieldLevels)) return undefined;
  const picked = {};
  for (const [name, columns] of Object.entries(fieldLevels)) {
    const dataset = server.datasets.get(name);
    if (!dataset || !isObject(columns)) continue;
    const kept = pickTableFieldLevels({ ...dataset, name }, columns, skipped);
    if (kept) picked[name] = kept;
  }
  if (!nonEmpty(picked)) return undefined;
  FieldLevelsSchema.parse(picked);
  return picked;
}

function pickEditable(server, editable, skipped) {
  if (!isObject(editable)) return undefined;
  const picked = {};
  for (const [name, on] of Object.entries(editable)) {
    const dataset = server.datasets.get(name);
    if (!dataset) continue;
    if (typeof on !== 'boolean') throw new Error('Invalid editable flag');
    if (on && !dataset.profile.primaryKey) skipped.push(noKeyNote(name));
    else picked[name] = on;
  }
  return nonEmpty(picked);
}

function pickMembers(server, rawMembers) {
  const members = new Map();
  for (const entry of Array.isArray(rawMembers) ? rawMembers : []) {
    if (!isObject(entry)) throw new Error('Invalid member entry');
    const member = AddMemberSchema.parse({ email: entry.email, role: entry.role ?? 'staff' });
    const isOwner = Boolean(server.ownerEmail) && member.email === server.ownerEmail;
    if (!isOwner && !members.has(member.email)) members.set(member.email, member);
  }
  return [...members.values()];
}

function assertSafeSummary(summary) {
  if (!Array.isArray(summary)) return;
  if (summary.some((line) => typeof line === 'string' && looksLikeInjection(line))) {
    throw new Error('Unsafe summary text');
  }
}

const MODE_LINES = Object.freeze({
  public: 'Turn on public mode so marked items have an anonymous public link.',
  private: 'Switch to private mode so only signed-in users can connect.',
});

/** One line per entry of `record`, written by `line(name, value)`. */
const linesFor = (record, line) => Object.entries(record ?? {}).map(([k, v]) => line(k, v));

function fieldLevelLines(fieldLevels) {
  return Object.entries(fieldLevels ?? {}).flatMap(([table, fields]) =>
    linesFor(fields, (column, level) => `Set "${table}.${column}" visibility to ${level}.`),
  );
}

/**
 * One plain sentence per proposed change, in a fixed order, followed by `notes`.
 * @param {object} settings a validated settings patch
 * @param {{ email: string, role: string }[]} members
 * @param {string[]} notes changes that were skipped, and why
 * @returns {string[]}
 */
export function buildSummary(settings, members, notes) {
  const { mode, audiences, fieldLevels, editable } = settings;
  return [
    ...(mode ? [MODE_LINES[mode] ?? MODE_LINES.private] : []),
    ...linesFor(audiences?.datasets, (t, a) => `Set table "${t}" audience to ${a}.`),
    ...linesFor(audiences?.documents, (id, a) => `Set document "${id}" audience to ${a}.`),
    ...fieldLevelLines(fieldLevels),
    ...linesFor(editable, (t, on) =>
      on ? `Allow confirmed edits on "${t}".` : `Make "${t}" read-only.`,
    ),
    ...members.map((member) => `Add ${member.email} as ${member.role}.`),
    ...notes,
  ];
}

/**
 * Validates and filters a proposed settings + members payload against `server`, dropping any
 * unknown table, document, or column names. Throws when invalid or unsafe.
 * @param {{ datasets: Map<string, object>, documents: { id: string }[], ownerEmail?: string }} server
 * @param {unknown} raw
 * @returns {{ proposal: { settings: object, members: object[] }, summary: string[] }}
 */
export function sanitizeConfigureProposal(server, raw) {
  if (!isPlainObject(raw)) throw new Error('Not an object');
  const proposed = isPlainObject(raw.settings) ? raw.settings : {};
  const skipped = [];
  const settings = compact({
    mode: pickMode(proposed.mode),
    audiences: pickAudiences(server, proposed.audiences),
    fieldLevels: pickFieldLevels(server, proposed.fieldLevels, skipped),
    editable: pickEditable(server, proposed.editable, skipped),
  });
  if (nonEmpty(settings)) SettingsSchema.parse(settings);

  const members = pickMembers(server, raw.members);
  const written = cleanList(raw.summary, { maxItems: 10, maxLength: 180 });
  assertSafeSummary(raw.summary);
  const summary = written.length ? written : buildSummary(settings, members, skipped);
  return { proposal: { settings, members }, summary };
}

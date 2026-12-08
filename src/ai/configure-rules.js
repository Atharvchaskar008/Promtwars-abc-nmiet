import { plainText } from '../text.js';
import {
  findMatchingColumns,
  findMatchingDatasets,
  findMatchingDocuments,
  parseMembersFromText,
} from './configure-match.js';
import {
  buildSummary,
  compact,
  keyNote,
  masksKey,
  noKeyNote,
  nonEmpty,
} from './configure-sanitize.js';

/** Phrases that set a field level, strongest first: the first match wins. */
const FIELD_LEVEL_PHRASES = Object.freeze([
  ['hidden', /\b(remove|drop|completely hide|never (?:show|expose|return))\b/i],
  ['restricted', /\b(hide|mask|private|restrict|protect)\b/i],
  ['internal', /\b(unmask|unhide|show)\b/i],
]);

const WANTS_PUBLIC = /\b(public|publish|anyone|customers?\s+(?:can|may)\s+(?:see|read|ask))\b/i;
const NOT_PUBLIC = /\b(not public|no longer public)\b/i;
const WANTS_PRIVATE = /\b(private|internal only|team only|hide from public|unpublish)\b/i;
const ALL_TABLES = /\b(all|everything|all tables)\b/i;
const WANTS_READ_ONLY = /\b(read[- ]?only|disable edits|stop edits|no edits)\b/i;
const WANTS_EDITABLE = /\b(edit|editable|update|modify|add records?)\b/i;

const NOTHING_FOUND = 'No matching settings or team changes found. Name a table, column, or email.';

/** `{ name: value }` for each name, or undefined when there are none. */
const allSetTo = (names, value) => nonEmpty(Object.fromEntries(names.map((name) => [name, value])));

/** The field level the instruction asks for, or null. */
function requestedFieldLevel(text) {
  return FIELD_LEVEL_PHRASES.find(([, phrase]) => phrase.test(text))?.[0] ?? null;
}

function fieldLevelRules({ server, text, tables }, skipped) {
  const level = requestedFieldLevel(text);
  if (!level) return undefined;
  const datasets = tables.length
    ? tables.map((name) => server.datasets.get(name))
    : [...server.datasets.values()];
  const fieldLevels = {};
  for (const dataset of datasets) {
    for (const column of findMatchingColumns(dataset, text)) {
      if (masksKey(dataset, column, level)) {
        skipped.push(keyNote(dataset.name, column));
        continue;
      }
      fieldLevels[dataset.name] = { ...fieldLevels[dataset.name], [column]: level };
    }
  }
  return nonEmpty(fieldLevels);
}

function audienceRules({ server, text, tables, documents }) {
  const wantsPrivate = WANTS_PRIVATE.test(text);
  const wantsPublic = WANTS_PUBLIC.test(text) && !NOT_PUBLIC.test(text) && !wantsPrivate;
  if (wantsPublic) {
    const publicTables =
      tables.length || !ALL_TABLES.test(text) ? tables : [...server.datasets.keys()];
    const audiences = compact({
      datasets: allSetTo(publicTables, 'public'),
      documents: allSetTo(documents, 'public'),
    });
    return { mode: 'public', audiences: nonEmpty(audiences) };
  }
  if (!wantsPrivate) return {};
  if (!tables.length && !documents.length) return { mode: 'private' };
  const audiences = compact({
    datasets: allSetTo(tables, 'internal'),
    documents: allSetTo(documents, 'internal'),
  });
  return { audiences };
}

function editableRules({ server, text, tables }, skipped) {
  const readOnly = WANTS_READ_ONLY.test(text);
  const editable = !readOnly && WANTS_EDITABLE.test(text);
  if (!editable && !readOnly) return undefined;
  const keyed = [...server.datasets.values()].filter((d) => d.profile.primaryKey);
  const targets = tables.length ? tables : keyed.map((d) => d.name);
  const flags = {};
  for (const name of targets) {
    const dataset = server.datasets.get(name);
    if (!dataset) continue;
    if (editable && !dataset.profile.primaryKey) skipped.push(noKeyNote(name));
    else flags[name] = editable;
  }
  return nonEmpty(flags);
}

/**
 * Deterministic rules fallback for `POST /api/servers/:id/configure`. Never mutates `server`.
 * @param {{ datasets: Map<string, object>, documents: { id: string, title: string }[], ownerEmail?: string }} server
 * @param {string} instruction
 * @returns {{ proposal: { settings: object, members: object[] }, summary: string[], source: 'rules' }}
 */
export function rulesConfigure(server, instruction) {
  const text = plainText(instruction, 500);
  const context = {
    server,
    text,
    tables: findMatchingDatasets(server, text),
    documents: findMatchingDocuments(server, text),
  };
  const skipped = [];
  const fieldLevels = fieldLevelRules(context, skipped);
  const { mode, audiences } = audienceRules(context);
  const editable = editableRules(context, skipped);
  const settings = compact({ fieldLevels, mode, audiences, editable });
  const members = parseMembersFromText(server, text);

  const summary = buildSummary(settings, members, skipped);
  return {
    proposal: { settings, members },
    summary: summary.length ? summary : [NOTHING_FOUND],
    source: 'rules',
  };
}

import { z } from 'zod';
import { looksLikeInjection } from '../engine/injection.js';
import { defineTool } from '../engine/registry.js';
import { singular } from '../engine/relations.js';
import { ToolError } from '../engine/tool-error.js';
import { confirmChange } from './apply.js';
import {
  CHANGE_ID,
  editorView,
  proposalResult,
  requireCredential,
  savePending,
} from './changes.js';
import { undoMyChange } from './undo.js';
import { allowedValues, validateChanges, validateNewRecord, writableColumns } from './validate.js';

const blocked = (errors) => new ToolError(`Can't propose this change:\n- ${errors.join('\n- ')}`);

const editableDataset = (server, name) => {
  const dataset = server.datasets.get(name);
  if (!dataset?.editable || !dataset.profile.primaryKey) {
    throw new ToolError(`"${name}" can't be changed over MCP`);
  }
  return dataset;
};

/**
 * `propose_add_<dataset>`: validates a new record and stores it as a proposal. Nothing changes.
 * @param {object} server
 * @param {string} datasetName
 * @param {{ record: Record<string, unknown> }} args
 * @param {{ today: string, now: number, actor: object, credential: object }} ctx
 */
export async function proposeAdd(server, datasetName, { record }, ctx) {
  const dataset = editableDataset(server, datasetName);
  requireCredential(ctx);
  const result = await validateNewRecord(server, dataset, record, { today: ctx.today });
  if (result.errors.length) throw blocked(result.errors);
  const change = savePending(
    server,
    {
      kind: 'add',
      op: 'insert',
      dataset: dataset.name,
      key: result.key,
      row: result.row,
      warnings: result.warnings,
    },
    ctx,
  );
  return proposalResult(dataset, change, { record: editorView(dataset, result.row) });
}

/**
 * `propose_update_<dataset>`: validates field changes to one record and stores a proposal.
 * @param {object} server
 * @param {string} datasetName
 * @param {Record<string, unknown>} args `{ <key field>: …, changes: { … } }`
 * @param {{ today: string, now: number, actor: object, credential: object }} ctx
 */
export async function proposeUpdate(server, datasetName, args, ctx) {
  const dataset = editableDataset(server, datasetName);
  const pk = dataset.profile.primaryKey;
  requireCredential(ctx);
  const result = await validateChanges(
    server,
    dataset,
    { key: args[pk], changes: args.changes },
    {
      today: ctx.today,
    },
  );
  if (result.errors.length) throw blocked(result.errors);
  const change = savePending(
    server,
    {
      kind: 'update',
      op: 'update',
      dataset: dataset.name,
      key: result.record[pk],
      changes: result.changes,
      before: result.before,
      warnings: result.warnings,
    },
    ctx,
  );
  return proposalResult(dataset, change, {
    record: editorView(dataset, { ...result.record, ...result.changes }),
    changes: Object.entries(result.changes).map(([field, to]) => ({
      field,
      from: result.before[field],
      to,
    })),
  });
}

const safeValues = (values) =>
  values.every((v) => v.length <= 40 && !looksLikeInjection(v)) ? values : null;

function fieldHint(column, level) {
  const allowed = allowedValues(column);
  const listed = allowed && safeValues(allowed);
  const parts = [column.type];
  if (listed) parts.push(`one of: ${listed.join(', ')}`);
  else if (allowed) parts.push('one of the values already used in this table');
  if (column.type === 'date') parts.push('YYYY-MM-DD, or today/tomorrow');
  if (level === 'restricted') parts.push('personal data: shown masked; set only when adding');
  return parts.join('; ');
}

const cell = (hint) =>
  z
    .union([z.string().max(1_000), z.number(), z.boolean(), z.null()])
    .optional()
    .describe(hint);

const CHANGE_ID_ARG = z
  .string()
  .regex(CHANGE_ID, 'change_id looks like chg_ followed by 24 characters')
  .describe('The change_id returned by a propose_* or undo_my_change call');

/**
 * Write tools for datasets the owner marked editable (editor scope only):
 * `propose_add_<ds>` and `propose_update_<ds>` per dataset, plus `confirm_change` and
 * `undo_my_change`. Unknown fields reach the validator so it can suggest the right name.
 * @param {object} server
 * @returns {object[]}
 */
export function writeTools(server) {
  const editable = [...server.datasets.values()].filter((d) => d.editable && d.profile.primaryKey);
  if (editable.length === 0) return [];
  const tools = [];
  for (const dataset of editable) {
    const pk = dataset.profile.primaryKey;
    const columns = [...writableColumns(dataset)];
    const updatable = columns.filter(([name, { level }]) => name !== pk && level !== 'restricted');
    const required = columns
      .filter(([name, { column }]) => name !== pk && column.nullPct === 0)
      .map(([name]) => name);
    const one = singular(dataset.name);
    const common = {
      scope: 'editor',
      family: 'write',
      write: true,
      datasets: [dataset.name],
    };
    tools.push(
      defineTool({
        ...common,
        name: `propose_add_${dataset.name}`.slice(0, 48),
        title: `Propose a new ${one}`,
        description: `Proposes adding one ${one} to ${dataset.name}. Nothing changes until the user approves the preview and you call confirm_change. ${pk} is generated when omitted.${required.length ? ` Required: ${required.join(', ')}.` : ''} The preview lists warnings such as possible duplicates or unusual values.`,
        inputSchema: z.object({
          record: z
            .looseObject(
              Object.fromEntries(columns.map(([n, c]) => [n, cell(fieldHint(c.column, c.level))])),
            )
            .describe(`Field values for the new ${one}`),
        }),
        reason: `The owner made "${dataset.name}" editable, so editors can propose new records; each one is validated and applied only after the person confirms.`,
        run: (srv, args, ctx) => proposeAdd(srv, dataset.name, args, ctx),
      }),
    );
    if (updatable.length) {
      tools.push(
        defineTool({
          ...common,
          name: `propose_update_${dataset.name}`.slice(0, 48),
          title: `Propose changes to a ${one}`,
          description: `Proposes changing fields of one ${one}, found by ${pk}. Changeable: ${updatable.map(([n]) => n).join(', ')}. Nothing changes until the user approves and you call confirm_change.`,
          inputSchema: z.object({
            [pk]: z
              .union([z.string().min(1).max(100), z.number()])
              .describe(`${pk} of the ${one} to change`),
            changes: z
              .looseObject(
                Object.fromEntries(
                  updatable.map(([n, c]) => [n, cell(fieldHint(c.column, c.level))]),
                ),
              )
              .describe('Only the fields to change, with their new values'),
          }),
          reason: `The owner made "${dataset.name}" editable, so editors can propose field changes; restricted fields stay owner-only.`,
          run: (srv, args, ctx) => proposeUpdate(srv, dataset.name, args, ctx),
        }),
      );
    }
  }
  const names = editable.map((d) => d.name);
  tools.push(
    defineTool({
      scope: 'editor',
      family: 'write',
      write: true,
      datasets: names,
      name: 'confirm_change',
      title: 'Confirm a proposed change',
      description:
        'Applies a change proposed in this conversation, only after the user has seen the preview and said yes. Only the connection that proposed it can confirm it, within 10 minutes.',
      inputSchema: z.object({ change_id: CHANGE_ID_ARG }),
      reason:
        'Every change needs an explicit confirmation from the person, so proposals and applying are separate steps.',
      run: (srv, args, ctx) => confirmChange(srv, args, ctx),
    }),
    defineTool({
      scope: 'editor',
      family: 'write',
      write: true,
      datasets: names,
      name: 'undo_my_change',
      title: 'Undo one of my changes',
      description:
        'Proposes reversing a change you confirmed in the last 24 hours. Like any proposal, it applies only after the user agrees and you call confirm_change.',
      inputSchema: z.object({ change_id: CHANGE_ID_ARG }),
      reason:
        'Mistakes happen: people can reverse their own recent changes; the owner can reverse any.',
      run: (srv, args, ctx) => undoMyChange(srv, args, ctx),
    }),
  );
  return tools;
}

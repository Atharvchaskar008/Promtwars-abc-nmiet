import { datasetView } from '../../src/engine/fields.js';
import { allowedValues } from '../../src/writes/validate.js';

/** Tools that act on an earlier proposal or change; sweeps skip them (see tests/writes). */
export const NEEDS_STATE = new Set(['confirm_change', 'undo_my_change']);

/** A new record for propose_add_*: an existing row's writable values, without its key. */
function sampleRecord(dataset) {
  const writable = datasetView(dataset, 'editor').columns.map((c) => c.name);
  const row = dataset.rows[0];
  return Object.fromEntries(
    writable
      .filter((name) => name !== dataset.profile.primaryKey && row[name] !== null)
      .map((name) => [name, row[name]]),
  );
}

/** A change for propose_update_*: a different allowed value of the first enum field. */
function sampleUpdate(dataset) {
  const pk = dataset.profile.primaryKey;
  const row = dataset.rows[0];
  const column = dataset.profile.columns.find((c) => c.name !== pk && allowedValues(c));
  const value = allowedValues(column).find((v) => v !== row[column.name]);
  return { [pk]: row[pk], changes: { [column.name]: value } };
}

/**
 * Valid sample arguments for any designed tool on a preset server, so tests can call every
 * tool (tools without required parameters get `{}`).
 * @param {object} server
 * @param {object} tool
 * @returns {object}
 */
export function sampleArgs(server, tool) {
  const dataset = server.datasets.get(tool.datasets[0]);
  if (tool.name.startsWith('propose_add_')) return { record: sampleRecord(dataset) };
  if (tool.name.startsWith('propose_update_')) return sampleUpdate(dataset);
  if (tool.name.startsWith('get_') && tool.family === 'lookup') {
    return { id: String(dataset.rows[0][dataset.profile.primaryKey]) };
  }
  const symbols = () => [...new Set(server.datasets.get('daily_prices').rows.map((r) => r.symbol))];
  const samples = {
    search_knowledge: () => ({ query: 'policy terms refund' }),
    get_document: () => ({ id: server.documents[0].id }),
    customer_overview: () => ({ customer_id: String(dataset.rows[0].customer_id) }),
    price_trend: () => ({ symbol: symbols()[0] }),
    compare_symbols: () => ({ symbols: symbols().slice(0, 3) }),
  };
  return samples[tool.name]?.() ?? {};
}

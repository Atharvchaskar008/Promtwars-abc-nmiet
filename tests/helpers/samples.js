import { datasetView } from '../../src/engine/fields.js';
import { allowedValues } from '../../src/writes/validate.js';
import { rowsOf } from './servers.js';

/** Tools that act on an earlier proposal or change; sweeps skip them (see tests/writes). */
export const NEEDS_STATE = new Set(['confirm_change', 'undo_my_change']);

/** A new record for propose_add_*: an existing row's writable values, without its key. */
async function sampleRecord(dataset) {
  const writable = datasetView(dataset, 'editor').columns.map((c) => c.name);
  const [row] = await rowsOf(dataset);
  return Object.fromEntries(
    writable
      .filter((name) => name !== dataset.profile.primaryKey && row[name] !== null)
      .map((name) => [name, row[name]]),
  );
}

/** A change for propose_update_*: a different allowed value of the first enum field. */
async function sampleUpdate(dataset) {
  const pk = dataset.profile.primaryKey;
  const [row] = await rowsOf(dataset);
  const column = dataset.profile.columns.find((c) => c.name !== pk && allowedValues(c));
  const value = allowedValues(column).find((v) => v !== row[column.name]);
  return { [pk]: row[pk], changes: { [column.name]: value } };
}

/**
 * Valid sample arguments for any designed tool on a preset server, so tests can call every
 * tool (tools without required parameters get `{}`).
 * @param {object} server
 * @param {object} tool
 * @returns {Promise<object>}
 */
export async function sampleArgs(server, tool) {
  const dataset = server.datasets.get(tool.datasets[0]);
  if (tool.name.startsWith('propose_add_')) return { record: await sampleRecord(dataset) };
  if (tool.name.startsWith('propose_update_')) return sampleUpdate(dataset);
  const first = async () => (await rowsOf(dataset))[0];
  if (tool.name.startsWith('get_') && tool.family === 'lookup') {
    return { id: String((await first())[dataset.profile.primaryKey]) };
  }
  const symbols = async () => [
    ...new Set((await rowsOf(server.datasets.get('daily_prices'))).map((r) => r.symbol)),
  ];
  const samples = {
    search_knowledge: async () => ({ query: 'policy terms refund' }),
    get_document: async () => ({ id: server.documents[0].id }),
    customer_overview: async () => ({ customer_id: String((await first()).customer_id) }),
    price_trend: async () => ({ symbol: (await symbols())[0] }),
    compare_symbols: async () => ({ symbols: (await symbols()).slice(0, 3) }),
  };
  return (await samples[tool.name]?.()) ?? {};
}

/**
 * Valid sample arguments for any designed tool on a preset server, so tests can call every
 * tool (tools without required parameters get `{}`).
 * @param {object} server
 * @param {object} tool
 * @returns {object}
 */
export function sampleArgs(server, tool) {
  const dataset = server.datasets.get(tool.datasets[0]);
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

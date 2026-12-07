/**
 * Naive English singular for table names (customers -> customer, categories -> category).
 * @param {string} name
 * @returns {string}
 */
export function singular(name) {
  if (name.endsWith('ies')) return `${name.slice(0, -3)}y`;
  if (/(ses|xes|ches|shes)$/.test(name)) return name.slice(0, -2);
  if (name.endsWith('s') && !name.endsWith('ss')) return name.slice(0, -1);
  return name;
}

/**
 * True when column `column` of one table is named like the primary key of `target`.
 * @param {string} column
 * @param {{ name: string, primaryKey: string }} target
 * @returns {boolean}
 */
export function namesMatch(column, target) {
  const base = singular(target.name);
  return (
    column === target.primaryKey ||
    column === `${base}_id` ||
    column === `${base}_${target.primaryKey}` ||
    (target.primaryKey.endsWith('_id') && column === `${base}_${target.primaryKey.slice(0, -3)}`)
  );
}

/**
 * Finds foreign keys between datasets: a column whose name matches another dataset's primary key
 * and whose non-empty values exist in that key for at least `minOverlap` of rows.
 * @param {{ name: string, profile: { primaryKey: string | null, columns: { name: string }[] }, rows: Record<string, unknown>[] }[]} datasets
 * @param {{ minOverlap?: number }} [options]
 * @returns {{ from: { dataset: string, column: string }, to: { dataset: string, column: string }, overlap: number }[]}
 */
export function detectRelations(datasets, { minOverlap = 0.8 } = {}) {
  const keySets = new Map(
    datasets
      .filter((d) => d.profile.primaryKey)
      .map((d) => [d.name, new Set(d.rows.map((r) => String(r[d.profile.primaryKey] ?? '')))]),
  );
  const relations = [];
  for (const source of datasets) {
    for (const { name: column } of source.profile.columns) {
      if (column === source.profile.primaryKey) continue;
      const values = source.rows
        .map((r) => r[column])
        .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
        .map(String);
      if (values.length === 0) continue;
      let best = null;
      for (const target of datasets) {
        const primaryKey = target.profile.primaryKey;
        if (target === source || !primaryKey) continue;
        if (!namesMatch(column, { name: target.name, primaryKey })) continue;
        const keys = keySets.get(target.name);
        const overlap = values.filter((v) => keys.has(v)).length / values.length;
        if (overlap >= minOverlap && (!best || overlap > best.overlap)) {
          best = { target: target.name, primaryKey, overlap };
        }
      }
      if (best) {
        relations.push({
          from: { dataset: source.name, column },
          to: { dataset: best.target, column: best.primaryKey },
          overlap: Math.round(best.overlap * 100) / 100,
        });
      }
    }
  }
  return relations;
}

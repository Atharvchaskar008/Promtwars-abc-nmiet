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

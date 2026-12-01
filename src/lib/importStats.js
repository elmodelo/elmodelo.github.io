export const IMPORT_PAGE_SIZE = 20;

export async function fetchImports(client, page, signal) {
  const { data, error } = await client.schema('app').rpc('import_history', {
    p_limit: IMPORT_PAGE_SIZE, p_offset: page * IMPORT_PAGE_SIZE,
  }).abortSignal(signal);
  if (signal?.aborted) throw new Error('Aborted');
  if (error) throw new Error('Imports unavailable', { cause: error });
  if (!data || !Array.isArray(data.rows) || !Number.isSafeInteger(data.count) || data.count < 0) {
    throw new Error('Invalid import history');
  }
  return data;
}

const numeric = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Keep caller paths separate; inclusive durations cannot be summed across depths. */
export function timingRows(timing, depth = 0, path = []) {
  if (!object(timing)) return [];
  return Object.entries(timing).flatMap(([name, node]) => {
    if (!object(node)) return [];
    const key = [...path, name];
    return [{ name, key: JSON.stringify(key), depth, calls: numeric(node.calls), seconds: numeric(node.total_time) },
      ...timingRows(node.children, depth + 1, key)];
  });
}

export function importSummary(record) {
  const counts = record.stats?.transactions ?? record.stats;
  const roots = timingRows(record.timing).filter(({ depth }) => depth === 0);
  return {
    total: numeric(counts?.total), inserted: numeric(counts?.inserted),
    balancesInserted: numeric(record.stats?.balances?.inserted),
    seconds: roots.length && roots.every(({ seconds }) => seconds !== null)
      ? roots.reduce((sum, { seconds }) => sum + seconds, 0) : null,
  };
}

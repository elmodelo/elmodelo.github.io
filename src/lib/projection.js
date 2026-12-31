import { validateScenario } from './scenarios.js';

export async function fetchScenarios(client, signal) {
  const scenarios = [];
  const batchSize = 500;
  for (let offset = 0; ; offset += batchSize) {
    const { data, error } = await client.schema('finance').from('scenario')
      .select('id, name, created_at, params, average_from, average_to, inflation, end_date').order('name').order('id')
      .range(offset, offset + batchSize - 1).abortSignal(signal);
    if (error) throw new Error('Scenarios unavailable', { cause: error });
    if (!Array.isArray(data)) throw new Error('Invalid scenarios');
    scenarios.push(...data.map(validateScenario));
    if (data.length < batchSize) return scenarios;
  }
}

export async function fetchProjection(client, { trackedAccountIds, scenarioId, year, signal, params = {}, inflation = 3 }) {
  const { data, error } = await client.schema('finance').rpc('projection', {
    p_accounts: trackedAccountIds, p_scenario: scenarioId, p_start_year: year,
  }).abortSignal(signal);
  if (error) throw new Error('Projection unavailable', { cause: error });
  if (!data || data.start_year !== year || !Number.isInteger(data.end_year)
    || data.end_year < 1 || data.end_year > 9998 || !Array.isArray(data.rows)) {
    throw new Error('Invalid projection');
  }
  const length = Math.max(0, data.end_year - year + 1);
  const rows = data.rows.map((row) => {
    if (!row || typeof row.category_id !== 'string' || typeof row.category_name !== 'string'
      || !['CAD', 'USD'].includes(row.currency) || !Array.isArray(row.yearly_amounts)
      || row.yearly_amounts.length !== length) throw new Error('Invalid projection row');
    const yearly_amounts = row.yearly_amounts.map((value) => {
      if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === ''
        || !Number.isFinite(Number(value))) throw new Error('Invalid projection amount');
      return Number(value);
    });
    return { ...row, yearly_amounts };
  });
  return applyExpenseOverrides({ ...data, rows }, params, inflation);
}

// Client-owned expense overrides use inflation from the scenario column.
export function applyExpenseOverrides(projection, params, inflation = 3) {
  const overrides = new Map((params.expense_overrides ?? []).map((entry) => [entry.category_id, entry]));
  const inflationFactor = 1 + inflation / 100;
  return { ...projection, rows: projection.rows.map((row) => {
    const override = row.currency === 'CAD' ? overrides.get(row.category_id) : undefined;
    if (!override) return row;
    return { ...row, yearly_amounts: row.yearly_amounts.map((amount, index) => {
      const year = projection.start_year + index;
      if (year < override.start_year) return amount;
      // Params store positive expenses; projection outflows use negative amounts.
      const adjusted = -override.value * inflationFactor ** (year - override.start_year);
      if (!Number.isFinite(adjusted)) throw new Error('Invalid projection amount');
      return adjusted;
    }) };
  }) };
}

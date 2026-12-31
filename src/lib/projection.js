import { validateIncomeSources, validateScenario } from './scenarios.js';

export const INCOME_TAX_CATEGORY_ID = '65b050a4-f0fe-4b8c-8ed8-6017d57ba76e';

export function projectIncomeSources(sources, years, inflation = 3) {
  if (!Number.isFinite(inflation) || inflation < -100) throw new Error('Invalid inflation');
  return validateIncomeSources(sources).map((source) => ({
    name: source.name,
    yearly_amounts: years.map((year) => {
      if (year < source.start_year) return null;
      const amount = source.amount * (1 + inflation / 100) ** (year - source.base_year);
      if (!Number.isFinite(amount)) throw new Error('Invalid income amount');
      return amount;
    }),
  }));
}

// Amounts use the projection's negative-outflow convention. One-offs are positive.
export function calculateCadExpenses(rows, years, oneOffExpenses, taxRate) {
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate >= 100) throw new Error('Invalid tax rate');
  const netExpenses = years.map((year, index) => rows.reduce((sum, row) =>
    row.category_id === INCOME_TAX_CATEGORY_ID ? sum : sum + row.yearly_amounts[index], 0)
    - oneOffExpenses.reduce((sum, expense) => sum + (expense.enabled && expense.year === year ? expense.amount : 0), 0));
  const totals = netExpenses.map((amount) => amount / (1 - taxRate / 100));
  const taxes = totals.map((amount, index) => amount - netExpenses[index]);
  if (![...totals, ...taxes].every(Number.isFinite)) throw new Error('Invalid projection amount');
  return { totals, taxes };
}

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

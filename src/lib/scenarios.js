const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function scenarioYear(params) {
  return Number.isInteger(params.year_0) && params.year_0 >= 1 && params.year_0 <= 9998
    ? params.year_0 : new Date().getFullYear();
}

export function scenarioDraft(scenario) {
  const params = scenario.params;
  return {
    name: scenario.name,
    average_from: scenario.average_from,
    average_to: scenario.average_to,
    end_date: scenario.end_date,
    year_0: String(params.year_0 ?? new Date().getFullYear()),
    inflation: String(scenario.inflation),
    tax_rate: String(params.tax_rate ?? 0),
    rate_of_return: {
      value: String(params.rate_of_return?.value ?? 0),
      accounts: (params.rate_of_return?.accounts ?? []).map((entry) => ({ ...entry, value: String(entry.value) })),
    },
    expense_overrides: (params.expense_overrides ?? []).map((entry) => ({ ...entry, value: String(entry.value), start_year: String(entry.start_year ?? '') })),
    one_off_expenses: (params.one_off_expenses ?? []).map((entry) => ({ ...entry, year: String(entry.year), amount: String(entry.amount) })),
    income_sources: validateIncomeSources(params.income_sources).map((entry) => ({ ...entry,
      amount: String(entry.amount), base_year: String(entry.base_year), start_year: String(entry.start_year),
    })),
  };
}

function number(value, min = -Infinity, max = Infinity, integer = false) {
  if (String(value).trim() === '') throw new Error('Missing number');
  const result = Number(value);
  if (!Number.isFinite(result) || result < min || result > max || (integer && !Number.isInteger(result))) {
    throw new Error('Invalid number');
  }
  return result;
}

function date(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value))
    || new Date(value).toISOString().slice(0, 10) !== value || value.startsWith('0000')
    || value > '9998-12-31') throw new Error('Invalid date');
  return value;
}

function unique(entries, key) {
  if (entries.some((entry) => typeof entry[key] !== 'string' || !entry[key])
    || new Set(entries.map((entry) => entry[key])).size !== entries.length) throw new Error('Invalid overrides');
  return entries;
}

export function validateIncomeSources(sources = []) {
  if (!Array.isArray(sources) || sources.some((source) => !object(source)
    || typeof source.name !== 'string' || !source.name.trim()
    || typeof source.amount !== 'number' || !Number.isFinite(source.amount) || source.amount < 0
    || !Number.isInteger(source.base_year) || source.base_year < 1 || source.base_year > 9998
    || !Number.isInteger(source.start_year) || source.start_year < source.base_year || source.start_year > 9998)) {
    throw new Error('Invalid income sources');
  }
  return sources;
}

export function scenarioInput(draft, originalParams) {
  const input = checkedScenarioInput(draft, originalParams);
  if (input.params.tax_rate >= 100) throw new Error('Tax rate must be below 100%');
  return input;
}

function checkedScenarioInput(draft, originalParams) {
  validateIncomeSources(originalParams.income_sources);
  const name = draft.name.trim();
  if (!name) throw new Error('Missing name');
  const average_from = date(draft.average_from);
  const average_to = date(draft.average_to);
  if (average_from > average_to) throw new Error('Reversed averaging period');
  return { name, average_from, average_to, end_date: date(draft.end_date),
    inflation: number(draft.inflation, -100), params: {
    ...originalParams,
    year_0: number(draft.year_0, 1, 9998, true),
    tax_rate: number(draft.tax_rate, 0, 100),
    rate_of_return: {
      ...originalParams.rate_of_return,
      value: number(draft.rate_of_return.value),
      accounts: unique(draft.rate_of_return.accounts.map((entry) => ({ ...entry, value: number(entry.value) })), 'account_id'),
    },
    drawdown_strategy: originalParams.drawdown_strategy ?? [],
    expense_overrides: unique(draft.expense_overrides.map((entry) => {
      const value = number(entry.value, 0);
      if (value === 0) throw new Error('Positive expense required');
      return { ...entry, value, start_year: number(entry.start_year, 1, 9998, true) };
    }), 'category_id'),
    one_off_expenses: draft.one_off_expenses.map((entry) => {
      const amount = number(entry.amount, 0);
      if (!entry.name.trim() || amount === 0 || typeof entry.enabled !== 'boolean') throw new Error('Invalid one-off expense');
      return { ...entry, name: entry.name.trim(), year: number(entry.year, 1, 9998, true), amount };
    }),
    income_sources: validateIncomeSources(draft.income_sources.map((entry) => ({ ...entry,
      name: entry.name.trim(), amount: number(entry.amount, 0),
      base_year: number(entry.base_year, 1, 9998, true), start_year: number(entry.start_year, 1, 9998, true),
    }))),
  } };
}

export function validateScenario(scenario) {
  if (!scenario || typeof scenario.id !== 'string' || !scenario.id
    || typeof scenario.name !== 'string' || !scenario.name.trim()
    || typeof scenario.created_at !== 'string' || !Number.isFinite(Date.parse(scenario.created_at))
    || !object(scenario.params)) throw new Error('Invalid scenario');
  if (scenario.params.year_0 !== undefined && (!Number.isInteger(scenario.params.year_0)
    || scenario.params.year_0 < 1 || scenario.params.year_0 > 9998)) throw new Error('Invalid scenario year');
  date(scenario.average_from);
  date(scenario.average_to);
  date(scenario.end_date);
  if (typeof scenario.inflation !== 'number' || !Number.isFinite(scenario.inflation)
    || scenario.inflation < -100) throw new Error('Invalid scenario inflation');
  // Validate the editable schema before rendering arrays and controls.
  // Keep legacy 100% scenarios loadable so the user can correct them in the editor.
  checkedScenarioInput(scenarioDraft(scenario), scenario.params);
  return scenario;
}

export async function fetchScenarioChoices(client, signal) {
  async function pages(table, fields, column, value) {
    const items = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await client.schema('finance').from(table).select(fields)
        .eq(column, value).order('name').order('id').range(offset, offset + 499).abortSignal(signal);
      if (error) throw new Error('Scenario choices unavailable', { cause: error });
      if (!Array.isArray(data) || data.some((entry) => !entry || typeof entry.id !== 'string'
        || typeof entry.name !== 'string' || (table === 'account' && !['CAD', 'USD'].includes(entry.currency)))) {
        throw new Error('Invalid scenario choices');
      }
      items.push(...data);
      if (data.length < 500) return items;
    }
  }
  const [accounts, categories] = await Promise.all([
    pages('account', 'id, name, currency', 'type', 'INVESTMENT'),
    pages('category', 'id, name', 'cash_flow_type', 'EXPENSE'),
  ]);
  return { accounts, categories: categories.filter((entry) => entry.name.trim().toLowerCase() !== 'visa payment') };
}

export async function saveScenario(client, scenario, input) {
  const { data, error } = await client.schema('finance').rpc('save_scenario', {
    p_scenario: scenario.id, p_name: input.name, p_params: input.params,
    p_expected_name: scenario.name, p_expected_params: scenario.params,
    p_average_from: input.average_from, p_expected_average_from: scenario.average_from,
    p_average_to: input.average_to, p_expected_average_to: scenario.average_to,
    p_inflation: input.inflation, p_expected_inflation: scenario.inflation,
    p_end_date: input.end_date, p_expected_end_date: scenario.end_date,
  });
  if (error) throw Object.assign(new Error('Scenario save failed', { cause: error }), { code: error.code });
  return validateScenario(data);
}

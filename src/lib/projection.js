export async function fetchScenarios(client, signal) {
  const scenarios = [];
  const batchSize = 500;
  for (let offset = 0; ; offset += batchSize) {
    const { data, error } = await client.schema('finance').from('scenario')
      .select('id, created_at').order('created_at').order('id')
      .range(offset, offset + batchSize - 1).abortSignal(signal);
    if (error) throw new Error('Scenarios unavailable', { cause: error });
    if (!Array.isArray(data) || data.some((scenario) => !scenario
      || typeof scenario.id !== 'string' || !scenario.id
      || typeof scenario.created_at !== 'string' || !Number.isFinite(Date.parse(scenario.created_at)))) {
      throw new Error('Invalid scenarios');
    }
    scenarios.push(...data);
    if (data.length < batchSize) return scenarios;
  }
}

export async function fetchProjection(client, { trackedAccountIds, scenarioId, year, signal }) {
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
  return { ...data, rows };
}

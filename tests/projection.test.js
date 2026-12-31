import assert from 'node:assert/strict';
import { env } from 'node:process';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createClient } from '@supabase/supabase-js';
import { createServer } from 'vite';
import { applyExpenseOverrides, calculateCadExpenses, fetchProjection, fetchScenarios, INCOME_TAX_CATEGORY_ID, projectIncomeSources } from '../src/lib/projection.js';

const columns = { average_from: '2024-01-01', average_to: '2026-12-31', inflation: 3, end_date: '2076-12-17' };
const row = { category_id: 'groceries', category_name: 'Groceries', currency: 'CAD', yearly_amounts: [-100, '-103'] };
const report = { start_year: 2026, end_year: 2027, rows: [row] };
const clientFor = (data, inspect = () => {}) => createClient('http://127.0.0.1:54321', 'test-key', {
  global: { fetch: async (url, init) => {
    inspect(new URL(url), init);
    return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
  } },
});

test('projection passes the selected scenario, accounts and year, and preserves yearly values', async () => {
  const signal = new AbortController().signal;
  const data = await fetchProjection(clientFor(report, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/rpc/projection');
    assert.deepEqual(JSON.parse(init.body), { p_accounts: ['cad'], p_scenario: 'scenario-a', p_start_year: 2026 });
    assert.equal(new Headers(init.headers).get('content-profile'), 'finance');
    assert.equal(init.signal, signal);
  }), { trackedAccountIds: ['cad'], scenarioId: 'scenario-a', year: 2026, signal });
  assert.deepEqual(data.rows[0].yearly_amounts, [-100, -103]);
});

test('client overrides retain earlier history, start at face value and inflate only matching CAD expenses', async () => {
  const baseline = { start_year: 2027, end_year: 2030, rows: [
    { ...row, yearly_amounts: [-100, -103, -106, -109] },
    { ...row, currency: 'USD', yearly_amounts: [-20, -21, -22, -23] },
    { ...row, category_id: 'other', yearly_amounts: [0, 0, 0, 0] },
  ] };
  const snapshot = structuredClone(baseline);
  const params = { inflation: 999, expense_overrides: [{ category_id: row.category_id, value: 1000, start_year: 2028 }] };
  const data = await fetchProjection(clientFor(baseline), {
    trackedAccountIds: ['cad', 'usd'], scenarioId: 'scenario-a', year: 2027, params, inflation: 10,
  });
  for (const [index, expected] of [-100, -1000, -1100, -1210].entries()) {
    assert.ok(Math.abs(data.rows[0].yearly_amounts[index] - expected) < 1e-8);
  }
  assert.deepEqual(data.rows.slice(1), baseline.rows.slice(1));
  assert.deepEqual(baseline, snapshot, 'Historical data remain unchanged');
  assert.deepEqual(params.expense_overrides, [{ category_id: row.category_id, value: 1000, start_year: 2028 }]);
  const later = applyExpenseOverrides({ ...baseline, start_year: 2029,
    rows: baseline.rows.map(entry => ({ ...entry, yearly_amounts: entry.yearly_amounts.slice(2) })) }, params, 10);
  assert.deepEqual(later.rows[0].yearly_amounts, data.rows[0].yearly_amounts.slice(2),
    'Display starting year does not reset inflation');
});

test('client override inflation handles defaults, zero, deflation and minus 100 percent', () => {
  const baseline = { ...report, start_year: 2028, end_year: 2029 };
  const expense_overrides = [{ category_id: row.category_id, value: 1000, start_year: 2028 }];
  for (const [inflation, expected] of [[undefined, -1030], [0, -1000], [-10, -900], [-100, 0]]) {
    const amounts = applyExpenseOverrides(baseline, { expense_overrides }, inflation).rows[0].yearly_amounts;
    assert.equal(amounts[0], -1000);
    assert.ok(Math.abs(amounts[1] - expected) < 1e-8);
  }
  assert.deepEqual(applyExpenseOverrides(baseline, {}), baseline);
  assert.deepEqual(applyExpenseOverrides(baseline, { expense_overrides: [
    { ...expense_overrides[0], start_year: 2030 },
  ] }), baseline, 'Overrides after the projection horizon have no effect');
  assert.deepEqual(applyExpenseOverrides({ ...baseline, rows: [] }, { expense_overrides }).rows, []);
  const zeroHistory = { ...baseline, rows: [{ ...row, yearly_amounts: [0, 0] }] };
  assert.deepEqual(applyExpenseOverrides(zeroHistory, { expense_overrides }, 0).rows[0].yearly_amounts,
    [-1000, -1000], 'Categories with no historical spending can still have overrides');
});

test('malformed projections and RPC errors are rejected', async () => {
  const options = { trackedAccountIds: ['cad'], scenarioId: 'scenario-a', year: 2026 };
  for (const invalid of [null, { ...report, start_year: 2025 }, { ...report, rows: [{ ...row, yearly_amounts: [1] }] },
    { ...report, rows: [{ ...row, yearly_amounts: [null, 1] }] }, { ...report, rows: [{ ...row, currency: 'EUR' }] }]) {
    await assert.rejects(fetchProjection(clientFor(invalid), options));
  }
  const failing = createClient('http://127.0.0.1:54321', 'test-key', {
    global: { fetch: async () => new Response(JSON.stringify({ message: 'Unavailable' }),
      { status: 500, headers: { 'content-type': 'application/json' } }) },
  });
  await assert.rejects(fetchProjection(failing, options));
});

test('scenario choices are ordered, paginated and validated', async () => {
  const firstPage = Array.from({ length: 500 }, (_, index) => ({
    ...columns, id: `scenario-${index}`, name: `Scenario ${index}`, params: {}, created_at: '2024-01-01T00:00:00Z',
  }));
  const last = { ...columns, id: 'scenario-last', name: 'Last', params: {}, created_at: '2025-01-01T00:00:00Z' };
  const signal = new AbortController().signal;
  let requests = 0;
  const client = createClient('http://127.0.0.1:54321', 'test-key', {
    global: { fetch: async (url, init) => {
      const request = new URL(url);
      assert.equal(request.pathname, '/rest/v1/scenario');
      assert.equal(request.searchParams.get('order'), 'name.asc,id.asc');
      assert.equal(request.searchParams.get('select'), 'id,name,created_at,params,average_from,average_to,inflation,end_date');
      assert.equal(request.searchParams.get('offset'), String(requests * 500));
      assert.equal(request.searchParams.get('limit'), '500');
      assert.equal(new Headers(init.headers).get('accept-profile'), 'finance');
      assert.equal(init.signal, signal);
      return new Response(JSON.stringify(requests++ === 0 ? firstPage : [last]),
        { headers: { 'content-type': 'application/json' } });
    } },
  });
  assert.deepEqual(await fetchScenarios(client, signal), [...firstPage, last]);
  assert.equal(requests, 2);
  assert.deepEqual(await fetchScenarios(clientFor([]), signal), []);
  for (const invalid of [null, [{ id: 'a', created_at: 'invalid' }], [{ id: '', created_at: last.created_at }]]) {
    await assert.rejects(fetchScenarios(clientFor(invalid), signal));
  }
});

test('localized projection table reverses expense signs and totals every category separately by currency', async () => {
  env.VITE_SUPABASE_URL = 'http://127.0.0.1:54321';
  env.VITE_SUPABASE_ANON_KEY = 'test-key';
  const server = await createServer({ server: { middlewareMode: true, ws: false }, appType: 'custom' });
  try {
    const { ProjectionTable, default: ProjectionPanel } = await server.ssrLoadModule('/src/components/ProjectionPanel.tsx');
    const { StatusMessagesProvider } = await server.ssrLoadModule('/src/hooks/useStatusMessages.tsx');
    const { getLocaleMessages } = await server.ssrLoadModule('/src/locales/index.ts');
    for (const language of ['en', 'es']) {
      const messages = getLocaleMessages(language);
      const markup = renderToStaticMarkup(createElement(ProjectionTable, { messages, data: {
        ...report, rows: [
          { ...row, yearly_amounts: [-100, -103] },
          { ...row, category_id: 'adjustments', category_name: 'Adjustments', yearly_amounts: [20, -7] },
          { ...row, currency: 'USD', yearly_amounts: [0, 2] },
        ],
      } }));
      assert.equal((markup.match(/<table /g) ?? []).length, 2);
      assert.match(markup, /aria-label="CAD"/);
      assert.match(markup, /aria-label="USD"/);
      assert.match(markup, /<th scope="col">2026<\/th><th scope="col">2027<\/th>/);
      assert.match(markup, /<th scope="row">Groceries<\/th>/);
      const format = (amount) => new Intl.NumberFormat(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
      const tables = markup.match(/<table\b[^>]*>[\s\S]*?<\/table>/g);
      assert.ok(tables[0].includes(`<th scope="row">Groceries</th><td>${format(100)}</td><td>${format(103)}</td>`));
      assert.ok(tables[0].includes(`<th scope="row">Adjustments</th><td>${format(-20)}</td><td>${format(7)}</td>`));
      assert.ok(tables[1].includes(`<th scope="row">Groceries</th><td>${format(0)}</td><td>${format(-2)}</td>`));
      for (const [index, totals] of [[0, [80, 110]], [1, [0, -2]]]) {
        assert.ok(tables[index].includes(`<tbody><tr class="cash-flow-total"><th scope="row">${messages.cashFlowExpenseTotal}</th>`
          + totals.map((amount) => `<td>${format(amount)}</td>`).join('') + '</tr></tbody>'));
      }
      const panel = renderToStaticMarkup(createElement(StatusMessagesProvider, null,
        createElement(ProjectionPanel, { messages, cashFlowAccountIds: [] })));
      assert.ok(panel.includes(messages.cashFlowNoAccounts));
      assert.ok(!panel.includes(messages.applyFilters));
    }
  } finally { await server.close(); }
});

test('one-offs are sorted, shown only in CAD and their year, and only enabled amounts enter totals', async () => {
  env.VITE_SUPABASE_URL = 'http://127.0.0.1:54321';
  env.VITE_SUPABASE_ANON_KEY = 'test-key';
  const server = await createServer({ server: { middlewareMode: true, ws: false }, appType: 'custom' });
  try {
    const { ProjectionTable } = await server.ssrLoadModule('/src/components/ProjectionPanel.tsx');
    const { getLocaleMessages } = await server.ssrLoadModule('/src/locales/index.ts');
    const expenses = [
      { name: 'Boat', year: 2027, amount: 2000, enabled: true },
      { name: 'Appliance', year: 2026, amount: 100, enabled: true },
      { name: 'Appliance', year: 2026, amount: 400, enabled: false },
      { name: 'Appliance', year: 2026, amount: 300, enabled: true },
      { name: 'Past', year: 2025, amount: 500, enabled: true },
      { name: 'Future', year: 2028, amount: 600, enabled: true },
    ];
    for (const language of ['en', 'es']) {
      const messages = getLocaleMessages(language);
      const format = amount => new Intl.NumberFormat(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
      const markup = renderToStaticMarkup(createElement(ProjectionTable, { messages, oneOffExpenses: expenses,
        data: { ...report, rows: [{ ...row, yearly_amounts: [-100, -103] }, { ...row, currency: 'USD', yearly_amounts: [-20, -21] }] } }));
      const [cad, usd] = markup.match(/<table\b[^>]*>[\s\S]*?<\/table>/g);
      const oneOffs = cad.match(/<tr class="projection-one-off">[\s\S]*?<\/tr>/g);
      assert.equal(oneOffs.length, 4);
      assert.ok(oneOffs[0].includes(`<s>Appliance</s></th><td><s>${format(400)}</s></td><td></td>`));
      assert.ok(oneOffs[1].includes(`<th scope="row">Appliance</th><td>${format(300)}</td><td></td>`));
      assert.ok(oneOffs[2].includes(`<th scope="row">Appliance</th><td>${format(100)}</td><td></td>`));
      assert.ok(oneOffs[3].includes(`<th scope="row">Boat</th><td></td><td>${format(2000)}</td>`));
      assert.ok(cad.includes(`<td>${format(500)}</td><td>${format(2103)}</td></tr></tbody>`));
      assert.ok(usd.includes(`<td>${format(20)}</td><td>${format(21)}</td></tr></tbody>`));
      assert.ok(!usd.includes('projection-one-off'));
      assert.ok(!markup.includes('Past') && !markup.includes('Future'));
      assert.ok(cad.indexOf('Boat') < cad.indexOf(messages.cashFlowExpenseTotal));
      const onlyOneOffs = renderToStaticMarkup(createElement(ProjectionTable, { messages, oneOffExpenses: expenses,
        data: { ...report, rows: [] } }));
      assert.equal((onlyOneOffs.match(/<table /g) ?? []).length, 1);
      assert.ok(onlyOneOffs.includes('aria-label="CAD"'));
      assert.ok(onlyOneOffs.includes(`<td>${format(400)}</td><td>${format(2000)}</td></tr></tbody>`));
    }
    assert.deepEqual(expenses.map(expense => expense.name), ['Boat', 'Appliance', 'Appliance', 'Appliance', 'Past', 'Future']);
  } finally { await server.close(); }
});

test('CAD tax grosses up net expenses, ignores historical tax and includes only enabled yearly one-offs', () => {
  const rows = [
    { ...row, yearly_amounts: [-75000, -60000] },
    { ...row, category_id: INCOME_TAX_CATEGORY_ID, yearly_amounts: [-999999, -1] },
  ];
  const snapshot = structuredClone(rows);
  const oneOffs = [
    { year: 2027, amount: 15000, enabled: true },
    { year: 2026, amount: 20000, enabled: false },
    { year: 2025, amount: 10000, enabled: true },
  ];
  assert.deepEqual(calculateCadExpenses(rows, [2026, 2027], oneOffs, 25), {
    totals: [-100000, -100000], taxes: [-25000, -25000],
  });
  assert.deepEqual(calculateCadExpenses(rows, [2026, 2027], oneOffs, 0), {
    totals: [-75000, -75000], taxes: [0, 0],
  });
  assert.deepEqual(calculateCadExpenses([], [2026], [], 25), { totals: [0], taxes: [0] });
  for (const rate of [-1, 100, 101, NaN, Infinity]) {
    assert.throws(() => calculateCadExpenses(rows, [2026, 2027], oneOffs, rate), /Invalid tax rate/);
  }
  const fractional = calculateCadExpenses([{ ...row, yearly_amounts: [-100] }], [2026], [], 25.5);
  assert.ok(Math.abs(fractional.totals[0] - (-100 / 0.745)) < 1e-8);
  assert.deepEqual(rows, snapshot);
});

test('CAD renders computed tax and withdrawal below expenses without a fixed pension row; USD remains unchanged', async () => {
  env.VITE_SUPABASE_URL = 'http://127.0.0.1:54321';
  env.VITE_SUPABASE_ANON_KEY = 'test-key';
  const server = await createServer({ server: { middlewareMode: true, ws: false }, appType: 'custom' });
  try {
    const { ProjectionTable } = await server.ssrLoadModule('/src/components/ProjectionPanel.tsx');
    const { getLocaleMessages } = await server.ssrLoadModule('/src/locales/index.ts');
    for (const language of ['en', 'es']) {
      const messages = getLocaleMessages(language);
      const format = amount => new Intl.NumberFormat(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
      const data = { ...report, rows: [
        { ...row, yearly_amounts: [-75000, -60000] },
        { ...row, category_id: INCOME_TAX_CATEGORY_ID, category_name: 'Historical tax', yearly_amounts: [-999, -888] },
        { ...row, currency: 'USD', yearly_amounts: [-20, -21] },
      ] };
      const props = { messages, data, taxRate: 25, oneOffExpenses: [
        { name: 'Boat', year: 2027, amount: 15000, enabled: true },
      ] };
      const markup = renderToStaticMarkup(createElement(ProjectionTable, props));
      const [cad, usd] = markup.match(/<table\b[^>]*>[\s\S]*?<\/table>/g);
      const cells = amount => `<td>${format(amount)}</td><td>${format(amount)}</td>`;
      assert.ok(cad.includes(`<th scope="row">${messages.projectionIncomeTax}</th>${cells(25000)}`));
      assert.ok(!cad.includes('Historical tax'));
      assert.ok(cad.includes(`<th scope="row">${messages.cashFlowExpenseTotal}</th>${cells(100000)}`));
      assert.ok(cad.includes(`<th scope="row">${messages.projectionRequiredWithdrawal}</th>${cells(100000)}`));
      assert.ok(!cad.includes('CPP + OAS'));
      assert.ok(cad.indexOf(messages.cashFlowExpenseTotal) < cad.indexOf('projection-income'));
      assert.ok(cad.indexOf('projection-income') < cad.indexOf(messages.projectionRequiredWithdrawal));
      assert.ok(usd.includes(`<th scope="row">${messages.cashFlowExpenseTotal}</th><td>${format(20)}</td><td>${format(21)}</td>`));
      assert.ok(!usd.includes('projection-income') && !usd.includes(messages.projectionIncomeTax));
      const absentTax = renderToStaticMarkup(createElement(ProjectionTable, { ...props,
        data: { ...data, rows: data.rows.filter(entry => entry.category_id !== INCOME_TAX_CATEGORY_ID) } }));
      assert.equal(absentTax, markup, 'Computed tax is present even without a historical tax category');
      const invalid = renderToStaticMarkup(createElement(ProjectionTable, { ...props, taxRate: 100 }));
      assert.ok(invalid.includes(messages.scenarioTaxInvalid));
      assert.ok(!invalid.includes('<table'));
    }
  } finally { await server.close(); }
});

test('income sources compound from base year, stay blank until start, and retain list order and duplicate names', () => {
  const sources = [
    { name: 'Pension', amount: 1000, base_year: 2026, start_year: 2030 },
    { name: 'Pension', amount: 2000, base_year: 2030, start_year: 2030 },
    { name: 'Future', amount: 3000, base_year: 2030, start_year: 2040 },
  ];
  const snapshot = structuredClone(sources);
  const rows = projectIncomeSources(sources, [2029, 2030, 2031], 10);
  assert.deepEqual(rows.map(row => row.name), ['Pension', 'Pension', 'Future']);
  assert.equal(rows[0].yearly_amounts[0], null);
  assert.ok(Math.abs(rows[0].yearly_amounts[1] - 1464.1) < 1e-8);
  assert.ok(Math.abs(rows[0].yearly_amounts[2] - 1610.51) < 1e-8);
  assert.deepEqual(rows[1].yearly_amounts, [null, 2000, 2200]);
  assert.deepEqual(rows[2].yearly_amounts, [null, null, null]);
  assert.deepEqual(projectIncomeSources(sources, [2031], 10).map(row => row.yearly_amounts[0]),
    rows.map(row => row.yearly_amounts[2]), 'Changing the displayed start year does not reset inflation');
  for (const [inflation, expected] of [[undefined, 2060], [0, 2000], [-10, 1800], [-100, 0]]) {
    const result = projectIncomeSources([sources[1]], [2030, 2031], inflation)[0];
    assert.deepEqual(result.yearly_amounts, [2000, expected]);
  }
  assert.deepEqual(projectIncomeSources(undefined, [2030]), []);
  assert.throws(() => projectIncomeSources(sources, [2030], -101), /Invalid inflation/);
  assert.throws(() => projectIncomeSources([{ ...sources[1], amount: Number.MAX_VALUE }], [2031], 100), /Invalid income amount/);
  assert.deepEqual(sources, snapshot);
});

test('gross income sources reduce CAD withdrawals to zero without changing expenses or tax', async () => {
  env.VITE_SUPABASE_URL = 'http://127.0.0.1:54321';
  env.VITE_SUPABASE_ANON_KEY = 'test-key';
  const server = await createServer({ server: { middlewareMode: true, ws: false }, appType: 'custom' });
  try {
    const { ProjectionTable } = await server.ssrLoadModule('/src/components/ProjectionPanel.tsx');
    const { getLocaleMessages } = await server.ssrLoadModule('/src/locales/index.ts');
    const incomeSources = [
      { name: 'Public pension', amount: 2000, base_year: 2025, start_year: 2027 },
      { name: 'Work', amount: 10000, base_year: 2026, start_year: 2026 },
      { name: 'Work', amount: 80000, base_year: 2027, start_year: 2027 },
    ];
    for (const language of ['en', 'es']) {
      const messages = getLocaleMessages(language);
      const format = amount => new Intl.NumberFormat(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
      const data = { ...report, rows: [
        { ...row, yearly_amounts: [-75000, -60000] },
        { ...row, currency: 'USD', yearly_amounts: [-20, -21] },
      ] };
      const props = { messages, data, taxRate: 25, incomeSources, inflation: 10 };
      const markup = renderToStaticMarkup(createElement(ProjectionTable, props));
      const [cad, usd] = markup.match(/<table\b[^>]*>[\s\S]*?<\/table>/g);
      const cells = amounts => amounts.map(amount => `<td>${format(amount)}</td>`).join('');
      assert.ok(cad.includes(`<th scope="row">${messages.cashFlowExpenseTotal}</th>${cells([100000, 80000])}`));
      assert.ok(cad.includes(`<th scope="row">${messages.projectionIncomeTax}</th>${cells([25000, 20000])}`));
      assert.ok(cad.includes(`<th scope="row">${messages.projectionRequiredWithdrawal}</th>${cells([90000, 0])}`));
      assert.ok(cad.includes(`<th scope="row">Public pension</th><td></td><td>${format(2420)}</td>`));
      assert.ok(cad.includes(`<th scope="row">Work</th>${cells([10000, 11000])}`));
      assert.ok(cad.includes(`<th scope="row">Work</th><td></td><td>${format(80000)}</td>`));
      assert.ok(cad.indexOf('Public pension') < cad.indexOf('Work'));
      assert.equal((cad.match(/<th scope="row">Work<\/th>/g) ?? []).length, 2);
      assert.ok(!usd.includes('Public pension') && !usd.includes('Work'));
      const noExpenses = renderToStaticMarkup(createElement(ProjectionTable, { ...props, data: { ...report, rows: [] } }));
      assert.ok(noExpenses.includes('aria-label="CAD"'));
      assert.ok(noExpenses.includes(`<th scope="row">${messages.projectionRequiredWithdrawal}</th>${cells([0, 0])}`));
      const invalid = renderToStaticMarkup(createElement(ProjectionTable, { ...props,
        incomeSources: [{ ...incomeSources[0], amount: Number.MAX_VALUE }], inflation: 100 }));
      assert.ok(invalid.includes(messages.projectionError));
      assert.ok(!invalid.includes('<table'));
    }
  } finally { await server.close(); }
});

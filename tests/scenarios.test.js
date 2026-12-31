import assert from 'node:assert/strict';
import { env } from 'node:process';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { fetchScenarioChoices, saveScenario, scenarioDraft, scenarioInput, scenarioYear, validateScenario } from '../src/lib/scenarios.js';

const scenario = { id: 'original', name: 'Default', created_at: '2026-01-01T00:00:00Z',
  average_from: '2024-01-01', average_to: '2026-12-31', inflation: 3,
  end_date: '2076-12-17', params: { future_setting: { keep: true },
} };
const clientFor = (handler) => createClient('http://127.0.0.1:54321', 'test-key', {
  global: { fetch: async (url, init) => handler(new URL(url), init) },
});
const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

test('scenario defaults and edits preserve end date, unknown settings and deferred CAD data', () => {
  const draft = scenarioDraft(scenario);
  assert.equal(draft.year_0, String(new Date().getFullYear()));
  assert.equal(draft.tax_rate, '0');
  assert.deepEqual(draft.income_sources, []);
  assert.equal(draft.rate_of_return.value, '0');
  Object.assign(draft, { name: '  Retirement  ', year_0: '2029', tax_rate: '25.5', inflation: '-1' });
  draft.rate_of_return = { value: '-2.5', accounts: [{ account_id: 'investment', value: '4' }] };
  draft.expense_overrides = [{ category_id: 'travel', value: '40000', start_year: '2031' }];
  draft.one_off_expenses = [{ name: ' Boat ', year: '2027', amount: '100000', enabled: false }];
  const input = scenarioInput(draft, scenario.params);
  assert.equal(input.name, 'Retirement');
  assert.equal(input.params.year_0, 2029);
  assert.equal(input.params.tax_rate, 25.5);
  assert.equal(input.inflation, -1);
  assert.equal(input.end_date, '2076-12-17');
  for (const key of ['average_from', 'average_to', 'inflation', 'end_date']) {
    assert.equal(Object.hasOwn(input.params, key), false);
  }
  assert.deepEqual(input.params.future_setting, { keep: true });
  assert.deepEqual(input.params.rate_of_return, { value: -2.5, accounts: [{ account_id: 'investment', value: 4 }] });
  assert.deepEqual(input.params.expense_overrides, [{ category_id: 'travel', value: 40000, start_year: 2031 }]);
  assert.deepEqual(input.params.one_off_expenses, [{ name: 'Boat', year: 2027, amount: 100000, enabled: false }]);
  assert.deepEqual(input.params.drawdown_strategy, []);
  assert.equal(scenarioYear(input.params), 2029);
  assert.equal(scenario.params.year_0, undefined, 'Original snapshot is not mutated');
});

test('expense overrides load and round-trip their start year without changing the snapshot', () => {
  const selected = { ...scenario, params: { ...scenario.params,
    expense_overrides: [{ category_id: 'travel', value: 40000, start_year: 2032 }] } };
  const draft = scenarioDraft(selected);
  assert.deepEqual(draft.expense_overrides, [{ category_id: 'travel', value: '40000', start_year: '2032' }]);
  assert.deepEqual(scenarioInput(draft, selected.params).params.expense_overrides, selected.params.expense_overrides);
  assert.throws(() => validateScenario({ ...selected, params: { ...selected.params,
    expense_overrides: [{ category_id: 'travel', value: 40000 }] } }));
});

test('scenario validation rejects missing, impossible or reversed dates, invalid rates, years and duplicate overrides', () => {
  for (const changes of [
    { name: ' ' }, { average_from: '2024-02-30' }, { average_from: '0000-01-01' },
    { average_to: '2023-12-31' }, { year_0: '' }, { year_0: '2027.5' }, { year_0: '9999' },
    { end_date: 'infinity' }, { end_date: '9999-01-01' }, { inflation: '-101' }, { inflation: 'Infinity' }, { tax_rate: '-1' }, { tax_rate: '100' }, { tax_rate: '101' },
    { rate_of_return: { value: '', accounts: [] } },
    { rate_of_return: { value: '0', accounts: [{ account_id: 'a', value: '1' }, { account_id: 'a', value: '2' }] } },
    { expense_overrides: [{ category_id: 'c', start_year: '2028', value: '0' }] },
    { expense_overrides: [{ category_id: '', start_year: '2028', value: '20' }] },
    { expense_overrides: [{ category_id: 'c', start_year: '2028', value: '20' }, { category_id: 'c', start_year: '2028', value: '30' }] },
    ...['', '0', '9999', '2027.5', 'Infinity'].map((start_year) => ({ expense_overrides: [{ category_id: 'c', value: '20', start_year }] })),
    { one_off_expenses: [{ name: 'Boat', year: '2027', amount: '-5', enabled: true }] },
    { one_off_expenses: [{ name: 'Boat', year: '', amount: '5', enabled: true }] },
    { one_off_expenses: [{ name: 'Boat', year: '2027', amount: '5', enabled: 'true' }] },
  ]) assert.throws(() => scenarioInput({ ...scenarioDraft(scenario), ...changes }, scenario.params));
  for (const invalid of [null, { ...scenario, params: [] }, { ...scenario, average_from: undefined },
    { ...scenario, inflation: null }, { ...scenario, end_date: 'bad' }, { ...scenario, name: '' },
    { ...scenario, params: { rate_of_return: { accounts: {} } } },
    { ...scenario, params: { year_0: '2029' } }]) assert.throws(() => validateScenario(invalid));
});

test('legacy 100% tax scenarios remain editable, but must be corrected before saving', () => {
  const legacy = { ...scenario, params: { ...scenario.params, tax_rate: 100 } };
  assert.equal(validateScenario(legacy), legacy);
  const draft = scenarioDraft(legacy);
  assert.throws(() => scenarioInput(draft, legacy.params), /Tax rate/);
  draft.tax_rate = '99.999';
  assert.equal(scenarioInput(draft, legacy.params).params.tax_rate, 99.999);
});

test('investment account and expense choices are independent of Cash Flow selections and are paginated', async () => {
  const signal = new AbortController().signal;
  const accounts = Array.from({ length: 500 }, (_, index) => ({ id: String(index), name: `Investment ${index}`, currency: 'USD' }));
  const seen = [];
  const choices = await fetchScenarioChoices(clientFor((url, init) => {
    seen.push(url);
    assert.equal(init.signal, signal);
    assert.equal(url.searchParams.get('order'), 'name.asc,id.asc');
    assert.equal(url.searchParams.get('limit'), '500');
    if (url.pathname.endsWith('/account')) {
      assert.equal(url.searchParams.get('type'), 'eq.INVESTMENT');
      assert.equal(url.searchParams.has('id'), false);
      return response(url.searchParams.get('offset') === '0' ? accounts : [{ id: 'last', name: 'Untracked', currency: 'CAD' }]);
    }
    assert.equal(url.searchParams.get('cash_flow_type'), 'eq.EXPENSE');
    return response([{ id: 'visa', name: ' Visa Payment ' }, { id: 'travel', name: 'Travel' }]);
  }), signal);
  assert.equal(choices.accounts.length, 501);
  assert.equal(choices.accounts.at(-1).name, 'Untracked');
  assert.deepEqual(choices.categories, [{ id: 'travel', name: 'Travel' }]);
  assert.equal(seen.length, 3);
  await assert.rejects(fetchScenarioChoices(clientFor(() => response({ message: 'Denied' }, 403)), signal));
});

test('scenario saves carry the original snapshot, preserve conflict/name/permission errors and validate the saved row', async () => {
  const input = scenarioInput({ ...scenarioDraft(scenario), name: 'Copy', average_from: '2023-01-01',
    average_to: '2025-12-31', inflation: '8', end_date: '2080-06-01' }, scenario.params);
  const saved = { ...scenario, ...input, id: 'copy' };
  assert.deepEqual(await saveScenario(clientFor((url, init) => {
    assert.equal(url.pathname, '/rest/v1/rpc/save_scenario');
    assert.equal(new Headers(init.headers).get('content-profile'), 'finance');
    assert.deepEqual(JSON.parse(init.body), {
      p_scenario: scenario.id, p_name: 'Copy', p_params: input.params,
      p_expected_name: scenario.name, p_expected_params: scenario.params,
      p_average_from: input.average_from, p_expected_average_from: scenario.average_from,
      p_average_to: input.average_to, p_expected_average_to: scenario.average_to,
      p_inflation: input.inflation, p_expected_inflation: scenario.inflation,
      p_end_date: input.end_date, p_expected_end_date: scenario.end_date,
    });
    return response(saved);
  }), scenario, input), saved);
  for (const code of ['40001', '23505', '42501', '22023']) {
    await assert.rejects(saveScenario(clientFor(() => response({ code, message: 'Rejected' }, 409)), scenario, input), { code });
  }
  await assert.rejects(saveScenario(clientFor(() => response(null)), scenario, input));
});

test('scenario form renders the supplied scenario without a selector in both locales, with reader controls disabled', async () => {
  env.VITE_SUPABASE_URL = 'http://127.0.0.1:54321';
  env.VITE_SUPABASE_ANON_KEY = 'test-key';
  const server = await createServer({ server: { middlewareMode: true, ws: false }, appType: 'custom' });
  try {
    const { ScenarioEditor, default: ScenarioPanel } = await server.ssrLoadModule('/src/components/ScenarioPanel.tsx');
    const { PermissionsProvider } = await server.ssrLoadModule('/src/hooks/usePermissions.tsx');
    const { getLocaleMessages } = await server.ssrLoadModule('/src/locales/index.ts');
    const selected = { ...scenario, params: { ...scenarioInput(scenarioDraft(scenario), scenario.params).params,
      expense_overrides: [{ category_id: 'travel', value: 40000, start_year: 2032 }],
      income_sources: [{ name: 'Pension', amount: 12000, base_year: 2026, start_year: 2030 }],
    } };
    for (const locale of ['en', 'es']) {
      const messages = getLocaleMessages(locale);
      const props = { messages, selected, onSaved() {}, onReload() {}, onClose() {},
        choices: { accounts: [], categories: [{ id: 'travel', name: 'Travel' }] } };
      const render = (role) => renderToStaticMarkup(createElement(PermissionsProvider, { role }, createElement(ScenarioEditor, props)));
      const writer = render('WRITER');
      assert.doesNotMatch(writer, /scenario-selector/);
      assert.match(writer, /value="Default"/);
      for (const key of ['scenarioName', 'projectionStartYear', 'scenarioAverageFrom', 'scenarioAverageTo', 'scenarioInflation',
        'scenarioReturn', 'scenarioTax', 'scenarioAccountReturns', 'scenarioExpenseOverrides', 'scenarioOneOffs', 'scenarioDrawdown', 'scenarioSaveChanges',
        'scenarioIncomeSources', 'scenarioIncomeHelp', 'scenarioIncomeName', 'scenarioIncomeAmount', 'scenarioIncomeBaseYear',
        'scenarioIncomeStartYear', 'scenarioAddIncomeSource']) {
        assert.ok(writer.includes(messages[key]), key);
      }
      assert.match(writer, /<option value="travel" selected="">Travel<\/option>/);
      assert.match(writer, /id="[^"]*-override-year-0"[^>]*value="2032"/);
      assert.match(writer, /id="[^"]*-baseline-0"[^>]*value="40000"/);
      assert.match(writer, /id="[^"]*-income-name-0"[^>]*value="Pension"/);
      assert.match(writer, /id="[^"]*-income-amount-0"[^>]*min="0"[^>]*value="12000"/);
      assert.match(writer, /id="[^"]*-income-base-year-0"[^>]*step="1"[^>]*value="2026"/);
      assert.match(writer, /id="[^"]*-income-start-year-0"[^>]*min="2026"[^>]*value="2030"/);
      assert.ok(writer.includes(`${messages.scenarioRemove}: ${messages.scenarioIncomeName} 1`));
      assert.match(writer, /value="2024-01-01"/);
      assert.match(writer, /value="0"/);
      assert.doesNotMatch(writer, /<fieldset[^>]*disabled/);
      const reader = render('READER');
      assert.match(reader, /<fieldset[^>]*disabled/);
      assert.doesNotMatch(reader, /type="submit"/);
      const panel = renderToStaticMarkup(createElement(ScenarioPanel, props));
      assert.match(panel, /<dialog class="scenario-panel" aria-labelledby=/);
      assert.ok(panel.includes(messages.scenarioSettings));
      assert.doesNotMatch(panel, /<details/);
    }
  } finally { await server.close(); }
});

test('JSON income sources are validated and preserved when editing unrelated scenario parameters', () => {
  const sources = [
    { name: 'Pension', amount: 1000, base_year: 2026, start_year: 2030 },
    { name: 'Pension', amount: 0, base_year: 2027, start_year: 2027 },
  ];
  const selected = { ...scenario, params: { ...scenario.params, income_sources: sources } };
  assert.equal(validateScenario(selected), selected);
  const draft = scenarioDraft(selected);
  draft.tax_rate = '25';
  assert.deepEqual(scenarioInput(draft, selected.params).params.income_sources, sources);
  assert.deepEqual(scenarioInput(scenarioDraft(scenario), scenario.params).params.income_sources, []);
  for (const income_sources of [null, {}, [null], ...[
    { name: '' }, { name: ' ' }, { name: 4 }, { amount: -1 }, { amount: Infinity }, { amount: '1000' },
    { amount: null }, { base_year: 0 }, { base_year: 9999 }, { base_year: 2026.5 },
    { start_year: 2025 }, { start_year: 9999 }, { start_year: 2030.5 }, { start_year: '2030' },
  ].map(changes => [{ ...sources[0], ...changes }])]) {
    const invalid = { ...scenario, params: { ...scenario.params, income_sources } };
    assert.throws(() => validateScenario(invalid), /Invalid income sources/);
    assert.throws(() => scenarioInput(scenarioDraft(scenario), invalid.params), /Invalid income sources/);
  }
});

test('income source drafts support creation, edits and deletion while retaining order, duplicates and unknown settings', () => {
  const sources = [
    { name: 'Pension', amount: 12000.5, base_year: 2026, start_year: 2030, future_option: true },
    { name: 'Pension', amount: 0, base_year: 2027, start_year: 2027 },
  ];
  const selected = { ...scenario, params: { ...scenario.params, income_sources: sources } };
  const snapshot = structuredClone(selected);
  const draft = scenarioDraft(selected);
  assert.deepEqual(draft.income_sources, [
    { name: 'Pension', amount: '12000.5', base_year: '2026', start_year: '2030', future_option: true },
    { name: 'Pension', amount: '0', base_year: '2027', start_year: '2027' },
  ]);
  draft.income_sources[0] = { ...draft.income_sources[0], name: ' Updated pension ', amount: '15000.75', base_year: '2025', start_year: '2029' };
  draft.income_sources.push({ name: ' Work ', amount: '2000', base_year: '2026', start_year: '2026' });
  const input = scenarioInput(draft, selected.params);
  assert.deepEqual(input.params.income_sources, [
    { name: 'Updated pension', amount: 15000.75, base_year: 2025, start_year: 2029, future_option: true },
    sources[1],
    { name: 'Work', amount: 2000, base_year: 2026, start_year: 2026 },
  ]);
  assert.deepEqual(input.params.future_setting, selected.params.future_setting);
  draft.income_sources.splice(0, 1);
  assert.deepEqual(scenarioInput(draft, selected.params).params.income_sources, input.params.income_sources.slice(1));
  draft.income_sources = [];
  assert.deepEqual(scenarioInput(draft, selected.params).params.income_sources, []);
  assert.deepEqual(selected, snapshot);
});

test('income source edits reject incomplete fields, negative amounts and invalid or reversed years', () => {
  const source = { name: 'Pension', amount: '1000', base_year: '2026', start_year: '2030' };
  for (const changes of [
    { name: ' ' }, { amount: '' }, { amount: ' ' }, { amount: '-1' }, { amount: 'Infinity' },
    { base_year: '' }, { base_year: '0' }, { base_year: '9999' }, { base_year: '2026.5' },
    { start_year: '' }, { start_year: '0' }, { start_year: '9999' }, { start_year: '2030.5' }, { start_year: '2025' },
  ]) {
    const draft = scenarioDraft(scenario);
    draft.income_sources = [{ ...source, ...changes }];
    assert.throws(() => scenarioInput(draft, scenario.params), JSON.stringify(changes));
  }
});

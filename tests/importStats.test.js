import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchImports, importSummary, timingRows } from '../src/lib/importStats.js';

test('nested inclusive timings preserve callers and only roots contribute to duration', () => {
  const timing = { main: { total_time: 10, calls: 1, children: {
    parse: { total_time: 6, calls: 2, children: { read: { total_time: 2, calls: 2 } } },
    read: { total_time: 1, calls: 1 },
  } } };
  const rows = timingRows(timing);
  assert.deepEqual(rows.map(({ name, depth }) => [name, depth]), [['main', 0], ['parse', 1], ['read', 2], ['read', 1]]);
  assert.equal(new Set(rows.map(({ key }) => key)).size, 4);
  assert.deepEqual(importSummary({ timing, stats: { transactions: { total: 9, inserted: 0 } } }), { total: 9, inserted: 0, balancesInserted: null, seconds: 10 });
});

test('legacy stats and missing timing remain readable without inventing zeros', () => {
  assert.deepEqual(importSummary({ stats: { total: 3, inserted: 2 }, timing: {} }), { total: 3, inserted: 2, balancesInserted: null, seconds: null });
  assert.deepEqual(importSummary({}), { total: null, inserted: null, balancesInserted: null, seconds: null });
  assert.deepEqual(timingRows(null), []);
  assert.deepEqual(timingRows({ broken: null, main: { calls: 'bad', total_time: -1 } }).map(({ calls, seconds }) => [calls, seconds]), [[null, null]]);
});

test('summary uses aggregate inserted balance count and distinguishes zero from unavailable', () => {
  for (const inserted of [0, 3]) {
    assert.equal(importSummary({ stats: {
      balances: { total: 7, inserted, duplicates: 7 - inserted },
      accounts: [{ balances: { inserted: 1 } }],
    } }).balancesInserted, inserted);
  }
  for (const stats of [{}, { balances: null }, { balances: { inserted: -1 } }]) {
    assert.equal(importSummary({ stats }).balancesInserted, null);
  }
});

function mockClient(response, inspect = () => {}) {
  return { schema(schema) { assert.equal(schema, 'app'); return {
    rpc(name, args) {
      assert.equal(name, 'import_history'); inspect(args);
      return { abortSignal: async () => response };
    },
  }; } };
}

test('import history uses paginated RPC and preserves its total', async () => {
  const data = { rows: [{ id: 'one' }], count: 42 };
  assert.deepEqual(await fetchImports(mockClient({ data }, (args) => {
    assert.deepEqual(args, { p_limit: 20, p_offset: 20 });
  }), 1), data);
});

test('query errors, malformed responses and cancellation never appear as empty history', async () => {
  await assert.rejects(fetchImports(mockClient({ error: { message: 'denied' } }), 0), /Imports unavailable/);
  await assert.rejects(fetchImports(mockClient({ data: null }), 0), /Invalid import history/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(fetchImports(mockClient({ data: { rows: [], count: 0 } }), 0, controller.signal), /Aborted/);
  assert.deepEqual(await fetchImports(mockClient({ data: { rows: [], count: 0 } }), 0), { rows: [], count: 0 });
});

test('Imports sits between Preferences and My Account only for writers in both locales; panel denies other roles', async () => {
  const { createServer } = await import('vite');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { env } = await import('node:process');
  env.VITE_SUPABASE_URL = 'http://127.0.0.1:54321';
  env.VITE_SUPABASE_ANON_KEY = 'test-key';
  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
  try {
    const { default: Menu } = await server.ssrLoadModule('/src/components/Menu.tsx');
    const { default: Panel } = await server.ssrLoadModule('/src/components/ImportStatsPanel.tsx');
    const { PermissionsProvider } = await server.ssrLoadModule('/src/hooks/usePermissions.tsx');
    const { LoadingDialogProvider } = await server.ssrLoadModule('/src/components/LoadingDialog.tsx');
    const { getLocaleMessages } = await server.ssrLoadModule('/src/locales/index.ts');
    for (const locale of ['en', 'es']) {
      const messages = getLocaleMessages(locale);
      for (const role of [null, 'READER', 'WRITER']) {
        const render = (child) => renderToStaticMarkup(createElement(PermissionsProvider, { role }, child));
        const menu = render(createElement(Menu, { messages, section: 'imports', toggleTarget: null, onSelect() {} }));
        if (role === 'WRITER') {
          const importsPosition = menu.indexOf(`>${messages.imports}</button>`);
          assert.ok(importsPosition > menu.indexOf(`>${messages.preferences}</button>`));
          assert.ok(importsPosition < menu.indexOf(`>${messages.myAccount}</button>`));
          assert.ok(menu.includes(`aria-current="page">${messages.imports}</button>`));
          const panel = render(createElement(LoadingDialogProvider, {}, createElement(Panel, { messages })));
          assert.ok(panel.includes(messages.imports));
          assert.ok(panel.includes('aria-busy="true"'));
        } else {
          assert.ok(!menu.includes(`>${messages.imports}</button>`));
          assert.equal(render(createElement(Panel, { messages })), '');
        }
      }
    }
  } finally { await server.close(); }
});

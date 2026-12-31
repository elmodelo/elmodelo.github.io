import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../..', import.meta.url));
const mockClient = `
import { createClient } from '@supabase/supabase-js';
const columns = { average_from: '2024-01-01', average_to: '2026-12-31', inflation: 3,
  end_date: '2075-12-31' };
const defaults = { year_0: 2026, future_setting: {keep: true} };
if (new URLSearchParams(location.search).has('income')) defaults.income_sources = [
  {name:'Public pension',amount:3000,base_year:2026,start_year:2027},
  {name:'Part-time work',amount:2000,base_year:2026,start_year:2026}
];
if (new URLSearchParams(location.search).has('oneoffs')) defaults.one_off_expenses = [
  {name:'Boat',year:2027,amount:2000,enabled:true},
  {name:'Appliance',year:2026,amount:100,enabled:true},
  {name:'Appliance',year:2026,amount:400,enabled:false},
  {name:'Appliance',year:2026,amount:300,enabled:true},
  {name:'Past',year:2025,amount:500,enabled:true},
  {name:'Future',year:2076,amount:600,enabled:true}
];
const scenarios = [{...columns, id:'default', name:'Default', created_at:'2026-01-01T00:00:00Z', params:defaults},
  {...columns, id:'other', name:'Other', created_at:'2026-01-01T00:00:00Z', params:{...defaults, year_0: 2029}}];
window.scenarioQA = {requests:[], saveError:null};
export const supabase = createClient('http://127.0.0.1:54321', 'test-key', {
  auth: {persistSession:false, autoRefreshToken:false, detectSessionInUrl:false},
  global: {fetch: async (url, init) => {
    const path = new URL(url).pathname;
    const args = init.body ? JSON.parse(init.body) : null;
    window.scenarioQA.requests.push({path, args, query:new URL(url).search});
    if (path.endsWith('/rpc/projection')) {
      if (window.scenarioQA.holdProjection) await new Promise(resolve => { window.scenarioQA.releaseProjection = resolve; });
      if (window.scenarioQA.projectionError) return new Response(JSON.stringify({code:'22023',message:'Projection failed'}),
        {status:409,headers:{'content-type':'application/json'}});
    }
    let data, status=200;
    if (path.endsWith('/scenario')) data=scenarios;
    else if (path.endsWith('/account')) data=[{id:'untracked',name:'Untracked investment',currency:'USD'}];
    else if (path.endsWith('/category')) data=[{id:'travel',name:'Travel'}];
    else if (path.endsWith('/rpc/save_scenario')) {
      if (window.scenarioQA.saveError) {data={code:window.scenarioQA.saveError,message:'Rejected'};status=409;}
      else {
        const source=scenarios.find(s=>s.id===args.p_scenario);
        if (args.p_name!==source.name && scenarios.some(s=>s.name===args.p_name)) {data={code:'23505',message:'Name collision'};status=409;}
        else {
          data={...source, id:args.p_name===source.name?source.id:crypto.randomUUID(),name:args.p_name,params:args.p_params,
            average_from:args.p_average_from,average_to:args.p_average_to,inflation:args.p_inflation,end_date:args.p_end_date};
          const index=scenarios.findIndex(s=>s.id===data.id);
          if(index<0)scenarios.push(data);else scenarios[index]=data;
        }
      }
    } else if (path.endsWith('/rpc/projection')) data={start_year:args.p_start_year,end_year:2075,
      rows:['CAD','USD'].flatMap(currency=>Array.from({length:25},(_,i)=>({category_id:i===0?'travel':String(i),category_name:'Category '+i,currency,
        yearly_amounts:Array.from({length:2076-args.p_start_year},()=>-1000)})))};
    else throw new Error('Unexpected request '+path);
    return new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
  }}
});
`;
const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
<div id="root"></div><script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
import ProjectionPanel from '/src/components/ProjectionPanel.tsx';
import { PermissionsProvider } from '/src/hooks/usePermissions.tsx';
import { StatusMessagesProvider } from '/src/hooks/useStatusMessages.tsx';
import StatusBar from '/src/components/StatusBar.tsx';
import { LoadingDialogProvider } from '/src/components/LoadingDialog.tsx';
import { getLocaleMessages } from '/src/locales/index.ts';
import '/src/index.css';
import '/src/App.css';
import '/src/styles/controls.css';
import '/src/styles/cash-flow.css';
import '/src/styles/scenario.css';
const query = new URLSearchParams(location.search);
const messages = getLocaleMessages(query.get('locale') || 'en');
window.scenarioMessages = messages;
const Provider = query.has('spinner') ? LoadingDialogProvider : React.Fragment;
createRoot(document.getElementById('root')).render(<Provider><StatusMessagesProvider><PermissionsProvider role={query.get('role') || 'WRITER'}>
<main className="app-shell" data-theme={query.get('theme') || 'dark'}><header className="app-header" />
<section className="dashboard-layout"><div className="dashboard-main"><div className="dashboard-content">
<ProjectionPanel messages={messages} cashFlowAccountIds={['cad']} />
</div><StatusBar /></div></section></main></PermissionsProvider></StatusMessagesProvider></Provider>);
</script></body></html>`;
const server = await createServer({
  root,
  server: { host: '127.0.0.1', port: 5192, strictPort: true, ws: false },
  plugins: [{ name: 'scenario-editor-fixture', configureServer(s) {
    s.middlewares.use(async (req, res, next) => {
      if (!req.url.startsWith('/__scenario-qa')) return next();
      res.setHeader('Content-Type', 'text/html');
      // Vite only transforms JSX in a module with a JSX filename.
      const page = html.replace('<script type="module">', '<script type="module" src="/__scenario-fixture.jsx"></script><script type="text/plain">');
      res.end(await s.transformIndexHtml(req.url, page));
    });
  }, transform(code, id) { if (id.endsWith('/src/lib/supabaseClient.js')) return {code:mockClient, map:null}; }, resolveId(id) { if (id === '/__scenario-fixture.jsx') return id; },
  load(id) { if (id === '/__scenario-fixture.jsx') return html.split('<script type="module">')[1].split('</script>')[0]; } }],
});
const profile = mkdtempSync('/private/tmp/scenario-chrome-');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let chrome, socket;
try {
  await server.listen();
  chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--remote-debugging-port=9249', '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 60; i++) {
    try { targets = await (await fetch('http://127.0.0.1:9249/json')).json(); break; }
    catch { await delay(100); }
  }
  assert.ok(targets, 'Chrome did not start');
  socket = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(resolve => { socket.onopen = resolve; });
  let nextId = 0;
  const pending = new Map();
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (!message.id) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(message.error); else resolve(message.result);
  };
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await cdp('Runtime.evaluate', { expression, returnByValue: true });
    assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const waitFor = async expression => {
    for (let i=0;i<100;i++) { if(await evaluate(expression)) return; await delay(50); }
    assert.fail('Timed out: '+expression+'; '+await evaluate('document.body.innerText'));
  };
  const change = async (selector, value) => {
    await evaluate(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      const prototype = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', {bubbles:true}));
    })()`);
    await delay(40);
  };
  const click = async key => {
    await evaluate(`[...document.querySelectorAll('.scenario-panel button')].find(el => el.textContent===window.scenarioMessages[${JSON.stringify(key)}]).click()`);
    await delay(40);
  };
  const submit = async () => { await evaluate("document.querySelector('.scenario-panel form').requestSubmit()"); await delay(80); };
  const checkActions = async () => {
    for (const fraction of [0, 0.5, 1]) {
      const visible = await evaluate(`(() => {
        const panel = document.querySelector('.scenario-body');
        panel.scrollTop = (panel.scrollHeight - panel.clientHeight) * ${fraction};
        const bounds = panel.getBoundingClientRect();
        const actions = document.querySelector('.scenario-actions');
        return [...actions.querySelectorAll('button')].every(button => {
          const rect = button.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return rect.top >= bounds.top && rect.bottom <= bounds.bottom
            && rect.left >= bounds.left && rect.right <= bounds.right && button.contains(hit);
        });
      })()`);
      assert.equal(visible, true, `Save and Cancel remain visible at scroll fraction ${fraction}: ` + (visible ? '' : await evaluate(`
        JSON.stringify([...document.querySelectorAll('.scenario-panel, .scenario-heading, .scenario-actions, .scenario-actions button')]
          .map(el => ({tag: el.tagName, rect: el.getBoundingClientRect().toJSON()})))
      `)).toString());
    }
    await evaluate("document.querySelector('.scenario-body').scrollTop=0");
  };
  const cases=[[320,740,'en','light','WRITER'],[390,844,'es','dark','READER'],[800,360,'es','light','WRITER'],[1280,800,'en','dark','WRITER']];
  for (const [width,height,locale,theme,role] of cases) {
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,mobile:false,deviceScaleFactor:1});
    await cdp('Page.navigate',{url:`http://127.0.0.1:5192/__scenario-qa?locale=${locale}&theme=${theme}&role=${role}`});
    await waitFor("document.querySelectorAll('table').length===2");
    assert.equal(await evaluate("document.querySelector('dialog.scenario-panel')===null"),true);
    assert.equal(await evaluate("[...document.querySelector('.projection-scenario-select').options].map(o=>o.text).join(',')"),'Default,Other');
    await change('.projection-scenario-select','other');
    await waitFor("document.querySelector('table thead th:nth-child(2)').textContent==='2029'");
    assert.equal(await evaluate("document.querySelector('dialog.scenario-panel')===null"),true,'Quick switching does not open the editor');
    await change('.projection-scenario-select','default');
    await waitFor("document.querySelector('table thead th:nth-child(2)').textContent==='2026'");
    await evaluate("document.querySelector('.scenario-open-button').click()");
    await waitFor("document.querySelector('dialog.scenario-panel')?.matches(':modal')");
    await waitFor("!!document.querySelector('input[id$=\"-name\"]')");
    assert.equal(await evaluate("document.querySelector('.scenario-selector')===null"),true,'Scenario selection belongs to ProjectionPanel');
    assert.equal(await evaluate("window.scenarioQA.requests.filter(request => request.path.endsWith('/scenario')).length"),1,'The modal reuses the loaded scenario');
    assert.equal(await evaluate("document.querySelector('input[id$=\"-name\"]').value"),'Default');
    assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth"),true,`${width}: no page overflow`);
    assert.equal(await evaluate("document.querySelector('.panel-scroll').clientHeight>0"),true,'Projection remains visible');
    assert.equal(await evaluate("document.querySelector('.scenario-fields').matches(':disabled')"),role==='READER');
    if(role==='READER') {
      assert.equal(await evaluate("document.querySelector('.scenario-panel button[type=submit]')===null"),true);
    } else {
      await checkActions();
      await change('input[id$="-year"]','2030');
      assert.equal(await evaluate("document.querySelector('table thead th:nth-child(2)').textContent"),'2026','Unsaved year is not applied');
      await submit();
      await waitFor("document.querySelector('table thead th:nth-child(2)').textContent==='2030'");
      await waitFor("document.querySelector('dialog.scenario-panel')===null");
      assert.equal(await evaluate("document.activeElement.matches('.scenario-open-button')"),true,'Saving closes the modal and restores focus');
      assert.equal(await evaluate("document.querySelector('.projection-scenario-select').options.length"),2,'Updating a scenario does not duplicate its option');
      await evaluate("document.querySelector('.scenario-open-button').click()");
      await waitFor("!!document.querySelector('input[id$=\"-name\"]')");
      await change('input[id$="-name"]','Copy');
      assert.equal(await evaluate("document.querySelector('button[type=submit]').textContent===window.scenarioMessages.scenarioSave"),true);
      await click('scenarioAddAccount');
      await change('select[id*="-account-"]','untracked');
      await change('input[id*="-rate-"]','-2.5');
      await click('scenarioAddOverride');
      await change('select[id*="-category-"]','travel');
      await change('input[id*="-baseline-"]','40000');
      await change('input[id*="-override-year-"]','2032');
      await click('scenarioAddOneOff');
      await change('input[id*="-expense-name-"]','Boat');
      await change('input[id*="-expense-year-"]','2027');
      await change('input[id*="-expense-amount-"]','100000');
      await evaluate("document.querySelector('input[type=checkbox]').click()");
      await click('scenarioAddIncomeSource');
      await change('input[id*="-income-name-"]','Pension');
      await change('input[id*="-income-amount-"]','12000.50');
      assert.equal(await evaluate("document.querySelector('input[id*=\"-income-base-year-\"]').value"), '2030');
      assert.equal(await evaluate("document.querySelector('input[id*=\"-income-start-year-\"]').value"), '2030');
      await change('input[id*="-income-start-year-"]','2032');
      await click('scenarioAddIncomeSource');
      await evaluate("document.querySelectorAll('.scenario-income-source button')[1].click()");
      assert.equal(await evaluate("document.querySelectorAll('.scenario-income-source').length"), 1, 'Unsaved income sources can be removed');
      assert.equal(await evaluate("document.querySelector('.scenario-body').scrollWidth<=document.querySelector('.scenario-body').clientWidth"), true,
        `${width}: income controls fit the dialog`);
      await checkActions();
      await submit();
      await waitFor("document.querySelector('.projection-scenario-select').selectedOptions[0].textContent==='Copy'");
      assert.equal(await evaluate("document.querySelector('.projection-scenario-select').selectedOptions[0].textContent"),'Copy','A new scenario is selected in the projection dropdown');
      assert.equal(await evaluate("document.querySelector('.projection-scenario-select').options.length"),3);
      const saved = await evaluate("window.scenarioQA.requests.filter(r=>r.path.endsWith('/save_scenario')).at(-1).args");
      assert.equal(saved.p_scenario,'default');
      assert.deepEqual(saved.p_params.rate_of_return.accounts,[{account_id:'untracked',value:-2.5}]);
      assert.deepEqual(saved.p_params.expense_overrides,[{category_id:'travel',value:40000,start_year:2032}]);
      assert.deepEqual(saved.p_params.income_sources,[{name:'Pension',amount:12000.5,base_year:2030,start_year:2032}]);
      const format = value => new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
      const amounts = await evaluate("Array.from(document.querySelector('table[aria-label=CAD] tbody tr').querySelectorAll('td'), cell=>cell.textContent)");
      assert.deepEqual(amounts.slice(0, 4), [1000, 1000, 40000, 41200].map(format), 'Client applies the override at its start year and inflates subsequent years');
      assert.equal(await evaluate("document.querySelector('table[aria-label=USD] tbody tr td:nth-child(4)').textContent"), format(1000), 'USD history remains unchanged');

      assert.deepEqual(saved.p_params.one_off_expenses,[{name:'Boat',year:2027,amount:100000,enabled:false}]);
      assert.deepEqual(saved.p_params.future_setting,{keep:true});
      assert.equal(saved.p_end_date,'2075-12-31');
      await waitFor("document.querySelector('dialog.scenario-panel')===null");
      await evaluate("document.querySelector('.scenario-open-button').click()");
      await waitFor("!!document.querySelector('input[id$=\"-name\"]')");
      assert.equal(await evaluate("document.querySelector('input[id*=\"-income-amount-\"]').value"), '12000.5',
        'Saved income sources load when reopening Parameters');
      // Editing a copy must not change the original scenario.
      await change('input[id$="-name"]','Default');
      await submit();
      await waitFor("document.querySelector('[role=alert]')?.textContent.includes(window.scenarioMessages.scenarioNameConflict)");
      assert.equal(await evaluate("document.querySelector('.scenario-panel').matches(':modal')"),true,'Failed saves keep the modal open');
      await click('cancel');
      await waitFor("document.querySelector('dialog.scenario-panel')===null");
      assert.equal(await evaluate("document.activeElement.matches('.scenario-open-button')"),true,'Focus returns to opener');
      await evaluate("document.querySelector('.scenario-open-button').click()");
      await waitFor("!!document.querySelector('input[id$=\"-tax\"]')");
      await change('input[id$="-tax"]','20');
      await evaluate("window.scenarioQA.saveError='40001'");
      await submit();
      await waitFor("document.querySelector('[role=alert]')?.textContent.includes(window.scenarioMessages.scenarioConflict)");
      assert.equal(await evaluate("document.querySelector('input[id$=\"-tax\"]').value"),'20','Conflict preserves edits');
      // Native confirmation is stubbed so both decisions can be exercised.
      await evaluate("window.confirm=()=>false");
      await evaluate("document.querySelector('.scenario-panel').dispatchEvent(new Event('cancel', {cancelable:true}))");
      assert.equal(await evaluate("document.querySelector('.scenario-panel').matches(':modal')"),true,'Dismissal preserves unsaved edits when declined');
      assert.equal(await evaluate("document.querySelector('input[id$=\"-name\"]').value"),'Copy');
      await evaluate("window.confirm=()=>true");
    }
    await evaluate("document.querySelector('.scenario-heading button').click()");
    await waitFor("document.querySelector('dialog.scenario-panel')===null");
    assert.equal(await evaluate("document.activeElement.matches('.scenario-open-button')"),true,'Close restores focus');
    const scrolling=await evaluate(`(() => {
      const panel=document.querySelector('.panel-scroll');panel.scrollLeft=400;panel.scrollTop=100;
      return panel.scrollLeft>0 && panel.scrollTop>0;
    })()`);
    assert.equal(scrolling,true,`${width}: table scrolls after closing the modal`);
    console.log(`PASS ${width}x${height} ${locale} ${theme} ${role}: scenario editing, selection and scrolling`);
  }

  await cdp('Page.navigate',{url:'http://127.0.0.1:5192/__scenario-qa?spinner=1'});
  await waitFor("document.querySelectorAll('table').length===2 && !document.querySelector('[inert]')");
  await evaluate(`
    window.previousTable=document.querySelector('table');
    window.previousScroll=document.querySelector('.panel-scroll');
    window.previousScroll.scrollLeft=320;
    window.previousScroll.scrollTop=100;
    window.scenarioQA.holdProjection=true;
  `);
  await change('.projection-scenario-select','other');
  await waitFor("document.querySelector('.LoadingDialog').open");
  assert.equal(await evaluate("document.querySelector('table')===window.previousTable"),true,'The previous table stays mounted while loading');
  assert.equal(await evaluate("document.querySelector('table thead th:nth-child(2)').textContent"),'2026','The previous year remains visible until new data arrive');
  assert.equal(await evaluate("window.previousScroll.scrollLeft"),320,'Horizontal scroll position is preserved');
  assert.equal(await evaluate("window.previousScroll.scrollTop"),100,'Vertical scroll position is preserved');
  assert.equal(await evaluate("window.previousScroll.getAttribute('aria-busy')"),'true');
  await evaluate("window.scenarioQA.releaseProjection()");
  await waitFor("document.querySelector('table thead th:nth-child(2)').textContent==='2029' && !document.querySelector('[inert]')");
  assert.equal(await evaluate("document.querySelector('table')===window.previousTable"),true,'New results update the existing table');
  await evaluate("window.scenarioQA.projectionError=true");
  await change('.projection-scenario-select','default');
  await waitFor("document.querySelector('.LoadingDialog').open");
  await evaluate("window.scenarioQA.releaseProjection()");
  await waitFor("!!document.querySelector('[role=alert]') && !document.querySelector('[inert]')");
  assert.equal(await evaluate("document.querySelector('table thead th:nth-child(2)').textContent"),'2029','A failed request keeps the last successful data');
  assert.equal(await evaluate("window.previousScroll.getAttribute('aria-busy')"),'false');
  await evaluate("window.scenarioQA.projectionError=false; window.scenarioQA.holdProjection=false; document.querySelector('[role=alert] button').click()");
  await waitFor("document.querySelector('table thead th:nth-child(2)').textContent==='2026' && !document.querySelector('[inert]')");
  console.log('PASS projection refresh: previous data and scroll position remain visible behind the spinner; failed requests retain data and can be retried.');

  await cdp('Page.navigate',{url:'http://127.0.0.1:5192/__scenario-qa?oneoffs=1'});
  await waitFor("document.querySelectorAll('.projection-one-off').length===4");
  assert.equal(await evaluate("document.querySelector('table[aria-label=USD] .projection-one-off')===null"),true);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.projection-one-off')].map(row=>row.cells[1].textContent)"),['400.00','300.00','100.00','']);
  assert.equal(await evaluate("document.querySelector('table[aria-label=CAD] .cash-flow-total td').textContent"),'25,400.00');
  assert.equal(await evaluate("document.querySelector('.projection-one-off s').textContent"),'Appliance');
  await evaluate(`document.querySelector('.projection-one-off td').dispatchEvent(new MouseEvent('contextmenu',
    {bubbles:true,cancelable:true,clientX:innerWidth-2,clientY:innerHeight-2}))`);
  await waitFor("!!document.querySelector('.projection-one-off-popup:popover-open')");
  assert.equal(await evaluate(`(() => {
    const rect=document.querySelector('.projection-one-off-popup:popover-open').getBoundingClientRect();
    return rect.right<=innerWidth && rect.bottom<=innerHeight;
  })()`),true,'Popup stays inside viewport');
  await evaluate("document.querySelector('.projection-one-off-popup:popover-open input').click()");
  await waitFor("document.querySelector('table[aria-label=CAD] .cash-flow-total td').textContent==='25,800.00'");
  assert.equal(await evaluate("document.querySelector('.projection-one-off s')===null"),true);
  const toggled = await evaluate("window.scenarioQA.requests.filter(r=>r.path.endsWith('/save_scenario')).at(-1).args");
  assert.equal(toggled.p_scenario,'default');
  assert.equal(toggled.p_name,'Default');
  assert.equal(toggled.p_expected_params.one_off_expenses[2].enabled,false);
  assert.equal(toggled.p_params.one_off_expenses[2].enabled,true,'Sorted row updates its original array entry');
  assert.equal(toggled.p_params.one_off_expenses[1].enabled,true);
  assert.deepEqual(toggled.p_params.future_setting,{keep:true});
  await change('.projection-scenario-select','other');
  await waitFor("document.querySelector('table thead th:nth-child(2)').textContent==='2029'");
  await change('.projection-scenario-select','default');
  await waitFor("document.querySelectorAll('.projection-one-off').length===4 && !document.querySelector('.projection-one-off s')");
  await evaluate("window.scenarioQA.saveError='40001'; document.querySelector('.projection-one-off-name').dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true}))");
  await waitFor("!!document.querySelector('.projection-one-off-popup:popover-open')");
  assert.equal(await evaluate("document.activeElement.matches('.projection-one-off-popup input')"),true,'Keyboard opens and focuses toggle');
  await evaluate("document.querySelector('.projection-one-off-popup:popover-open input').click()");
  await waitFor("document.querySelector('[role=alert]')?.textContent.includes(window.scenarioMessages.scenarioConflict)");
  assert.equal(await evaluate("document.querySelector('table[aria-label=CAD] .cash-flow-total td').textContent"),'25,800.00','Failed saves preserve totals');
  await evaluate("window.scenarioQA.saveError=null; document.querySelector('[role=alert] button').click()");
  await waitFor("!document.querySelector('[role=alert]') && !document.querySelector('.projection-one-off-name').disabled");
  await evaluate("document.querySelector('.projection-one-off-name').click()");
  await waitFor("!!document.querySelector('.projection-one-off-popup:popover-open')");
  await evaluate("document.querySelector('.projection-one-off-popup:popover-open input').click()");
  await waitFor("document.querySelector('table[aria-label=CAD] .cash-flow-total td').textContent==='25,400.00'");
  assert.equal(await evaluate("document.querySelector('.projection-one-off s').textContent"),'Appliance');
  await waitFor("document.querySelector('.status-bar .status-message-success')?.textContent.includes(window.scenarioMessages.scenarioSaved)");
  assert.equal(await evaluate("document.querySelector('.projection-panel').textContent.includes(window.scenarioMessages.scenarioSaved)"),false,
    'Save confirmation appears in the shared bottom status bar');
  await delay(10300);
  assert.equal(await evaluate("document.querySelector('.status-bar').textContent.includes(window.scenarioMessages.scenarioSaved)"),false,
    'Save confirmation expires after ten seconds');
  await cdp('Page.navigate',{url:'http://127.0.0.1:5192/__scenario-qa?oneoffs=1&income=1'});
  await waitFor("document.querySelectorAll('.projection-income tr').length===4");
  await evaluate("document.querySelector('.scenario-open-button').click()");
  await waitFor("!!document.querySelector('input[id$=\"-tax\"]')");
  await change('input[id$="-tax"]', '100');
  const savesBeforeInvalidTax = await evaluate("window.scenarioQA.requests.filter(r=>r.path.endsWith('/save_scenario')).length");
  await submit();
  assert.equal(await evaluate("window.scenarioQA.requests.filter(r=>r.path.endsWith('/save_scenario')).length"), savesBeforeInvalidTax,
    '100% tax cannot be saved');
  assert.equal(await evaluate("document.querySelector('.scenario-panel').textContent.includes(window.scenarioMessages.scenarioTaxInvalid)"), true);
  await change('input[id$="-tax"]', '25');
  await submit();
  await waitFor("!document.querySelector('dialog.scenario-panel') && document.querySelector('table[aria-label=CAD] .cash-flow-total td').textContent==='33,866.67'");
  assert.equal(await evaluate("document.querySelector('.projection-income .cash-flow-total td').textContent"), '31,866.67',
    'Required withdrawal includes computed income tax and subtracts additional income');
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.projection-income tr')[2].querySelectorAll('td'),cell=>cell.textContent).slice(0,2)"), ['', '3,090.00'],
    'Income is blank until its start year and inflated from its base year');
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.projection-income tr')[3].querySelectorAll('td'),cell=>cell.textContent).slice(0,2)"), ['2,000.00', '2,060.00']);
  await evaluate("document.querySelector('.projection-one-off-name').click()");
  await waitFor("!!document.querySelector('.projection-one-off-popup:popover-open')");
  await evaluate("document.querySelector('.projection-one-off-popup:popover-open input').click()");
  await waitFor("document.querySelector('.projection-income .cash-flow-total td').textContent==='32,400.00'");
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('table[aria-label=CAD] tr')).find(
    row=>row.cells[0].textContent===window.scenarioMessages.projectionIncomeTax).cells[1].textContent`), '8,600.00',
    'Toggling one-offs recalculates both income tax and withdrawal');
  const incomeSaved = await evaluate("window.scenarioQA.requests.filter(r=>r.path.endsWith('/save_scenario')).at(-1).args.p_params.income_sources");
  assert.deepEqual(incomeSaved, [
    {name:'Public pension',amount:3000,base_year:2026,start_year:2027},
    {name:'Part-time work',amount:2000,base_year:2026,start_year:2026},
  ], 'Income sources survive parameter edits and one-off toggles');
  await evaluate("document.querySelector('.scenario-open-button').click()");
  await waitFor("document.querySelectorAll('.scenario-income-source').length===2");
  await change('input[id*="-income-name-0"]', 'Updated pension');
  await change('input[id*="-income-amount-0"]', '4000');
  await change('input[id*="-income-base-year-0"]', '2025');
  await change('input[id*="-income-start-year-0"]', '2024');
  const savesBeforeInvalidIncome = await evaluate("window.scenarioQA.requests.filter(r=>r.path.endsWith('/save_scenario')).length");
  await submit();
  assert.equal(await evaluate("window.scenarioQA.requests.filter(r=>r.path.endsWith('/save_scenario')).length"), savesBeforeInvalidIncome,
    'An income source cannot start before its base year');
  assert.equal(await evaluate("document.querySelector('input[id*=\"-income-start-year-0\"]').validity.rangeUnderflow"), true);
  await change('input[id*="-income-start-year-0"]', '2026');
  await evaluate("window.scenarioQA.saveError='40001'");
  await submit();
  assert.equal(await evaluate("document.querySelector('input[id*=\"-income-name-0\"]').value"), 'Updated pension', 'Save conflicts retain income edits');
  await evaluate("window.scenarioQA.saveError=null");
  await submit();
  await waitFor("!document.querySelector('.scenario-panel') && document.querySelector('.projection-income .cash-flow-total td').textContent==='28,280.00'");
  assert.equal(await evaluate("document.querySelectorAll('.projection-income tr')[2].cells[0].textContent"), 'Updated pension');
  await evaluate("document.querySelector('.scenario-open-button').click()");
  await waitFor("document.querySelectorAll('.scenario-income-source').length===2");
  await evaluate("document.querySelector('.scenario-income-source button').click()");
  await submit();
  await waitFor("!document.querySelector('.scenario-panel') && document.querySelectorAll('.projection-income tr').length===3");
  assert.equal(await evaluate("document.querySelector('.projection-income .cash-flow-total td').textContent"), '32,400.00',
    'Deleting a saved income source updates Required withdrawal');
  assert.equal(await evaluate("document.querySelector('.projection-income tr:last-child th').textContent"), 'Part-time work',
    'Deleting the first source retains the following source');
  await evaluate("document.querySelector('.scenario-open-button').click()");
  await waitFor("document.querySelectorAll('.scenario-income-source').length===1");
  await evaluate("document.querySelector('.scenario-income-source button').click()");
  await submit();
  await waitFor("!document.querySelector('.scenario-panel') && document.querySelectorAll('.projection-income tr').length===2");
  assert.equal(await evaluate("document.querySelector('.projection-income .cash-flow-total td').textContent"), '34,400.00',
    'Deleting all income sources restores the full withdrawal');
  console.log('PASS income source CRUD: create, reopen, edit, invalid years, save conflicts, remove one and remove all, with updated projections.');
  console.log('PASS tax and income: 100% validation, parameter updates, income sources, inflation, start years, and tax/withdrawal recalculation after one-off toggles.');
  await cdp('Page.navigate',{url:'http://127.0.0.1:5192/__scenario-qa?oneoffs=1&income=1&role=READER'});
  await waitFor("document.querySelectorAll('.projection-one-off').length===4");
  assert.equal(await evaluate("document.querySelector('.projection-one-off-name')===null"),true,'Readers cannot toggle expenses');
  await evaluate("document.querySelector('.scenario-open-button').click()");
  await waitFor("document.querySelectorAll('.scenario-income-source').length===2");
  assert.equal(await evaluate("[...document.querySelectorAll('.scenario-income-sources input, .scenario-income-sources button')].every(control=>control.matches(':disabled'))"), true,
    'Readers can view income sources but cannot change them');
  console.log('PASS one-offs: CAD rows, sorting, year amounts, enabled totals, right-click and keyboard toggles, saved array index, persistence, conflict recovery and reader permissions.');
} finally {
  socket?.close();
  if (chrome && chrome.exitCode === null) {
    const exited = new Promise(resolve => chrome.once('exit', resolve));
    chrome.kill();
    await exited;
  }
  await server.close();
  rmSync(profile, { recursive: true, force: true });
}

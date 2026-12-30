import { useEffect, useId, useState } from 'react';
import type { LocaleMessages } from '../locales/types';
import { fetchProjection, fetchScenarios } from '../lib/projection';
import { supabase } from '../lib/supabaseClient';
import LoadingDialog from './LoadingDialog';
import ScenarioPanel from './ScenarioPanel';
import { scenarioYear } from '../lib/scenarios';
import type { Scenario } from '../lib/scenarioTypes';

interface ProjectionRow {
  category_id: string;
  category_name: string;
  currency: string;
  yearly_amounts: number[];
}

interface Projection {
  start_year: number;
  end_year: number;
  rows: ProjectionRow[];
}

interface Props {
  messages: LocaleMessages;
  cashFlowAccountIds: string[];
}

export default function ProjectionPanel(props: Props) {
  return <ProjectionWorkspace key={JSON.stringify(props.cashFlowAccountIds)} {...props} />;
}

function ProjectionWorkspace({ messages, cashFlowAccountIds }: Props) {
  const titleId = useId();
  const scenarioId = useId();
  const [saved, setSaved] = useState(false);
  const [editingScenario, setEditingScenario] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [scenarioAttempt, setScenarioAttempt] = useState(0);
  const [scenarios, setScenarios] = useState<{ items: Scenario[]; error: boolean } | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [result, setResult] = useState<{ key: string; data: Projection | null; error: boolean } | null>(null);
  const selectedScenario = scenarios?.items.find((scenario) => scenario.id === selectedId) ?? scenarios?.items[0];
  const selectedScenarioId = selectedScenario?.id;
  const year = scenarioYear(selectedScenario?.params ?? {});
  const requestKey = `${selectedScenarioId ?? ''}:${year}:${attempt}`;
  const busy = cashFlowAccountIds.length > 0 && !!selectedScenarioId && result?.key !== requestKey;
  const selectScenario = (id: string) => { setSelectedId(id); setSaved(false); };

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    async function load() {
      try {
        const items = await fetchScenarios(supabase, controller.signal);
        if (active) setScenarios({ items, error: false });
      } catch {
        if (active) setScenarios({ items: [], error: true });
      }
    }
    void load();
    return () => { active = false; controller.abort(); };
  }, [scenarioAttempt]);

  useEffect(() => {
    if (!cashFlowAccountIds.length || !selectedScenarioId) return;
    const scenarioId = selectedScenarioId;
    const controller = new AbortController();
    let active = true;
    async function load() {
      try {
        const data = await fetchProjection(supabase, {
          trackedAccountIds: cashFlowAccountIds, scenarioId, year, signal: controller.signal,
        });
        if (active) setResult({ key: requestKey, data, error: false });
      } catch {
        if (active) setResult((previous) => ({ key: requestKey, data: previous?.data ?? null, error: true }));
      }
    }
    void load();
    return () => { active = false; controller.abort(); };
  }, [cashFlowAccountIds, year, selectedScenarioId, requestKey]);

  return <section className="dashboard-panel cash-flow-panel projection-panel" aria-labelledby={titleId}>
    <div className="cash-flow-heading">
      <h1 id={titleId}>{messages.projection}</h1>
      <div className="cash-flow-year projection-scenario-controls">
        <label htmlFor={scenarioId}>{messages.projectionScenario}</label>
        <select id={scenarioId} className="projection-scenario-select" value={selectedScenarioId ?? ''}
          disabled={!scenarios || scenarios.error || !scenarios.items.length}
          onChange={(event) => selectScenario(event.target.value)}>
          {!selectedScenario && <option value="">{scenarios ? messages.projectionNoScenarios : messages.loadingProjection}</option>}
          {scenarios?.items.map((scenario) => <option key={scenario.id} value={scenario.id}>{scenario.name}</option>)}
        </select>
        <button type="button" className="button button-secondary scenario-open-button" aria-haspopup="dialog"
          disabled={!selectedScenario} onClick={(event) => { event.currentTarget.focus(); setEditingScenario(true); }}>
          {messages.scenarioParametersButton}
        </button>
      </div>
    </div>
    {editingScenario && selectedScenario && scenarios && <ScenarioPanel messages={messages} selected={selectedScenario}
      onClose={() => setEditingScenario(false)}
      onSaved={(scenario) => {
        setScenarios({ items: [...scenarios.items.filter((item) => item.id !== scenario.id), scenario]
          .sort((a, b) => a.name.localeCompare(b.name, messages.language)), error: false });
        setSelectedId(scenario.id); setAttempt((value) => value + 1); setSaved(true); setEditingScenario(false);
      }} onReload={() => { setSaved(false); setScenarios(null); setScenarioAttempt((value) => value + 1); }} />}
    {saved && <p role="status">{messages.scenarioSaved}</p>}
    <LoadingDialog label={messages.loadingProjection} open={!scenarios || busy} />
    {scenarios?.error ? <div role="alert">
      <p className="form-message form-message-error">{messages.projectionScenariosError}</p>
      <button type="button" className="button button-secondary" onClick={() => {
        setScenarios(null); setScenarioAttempt((value) => value + 1);
      }}>{messages.retry}</button>
    </div> : scenarios && !scenarios.items.length ? <p>{messages.projectionNoScenarios}</p>
      : !cashFlowAccountIds.length ? <p>{messages.cashFlowNoAccounts}</p> : null}
    {cashFlowAccountIds.length > 0 && <>
      {!busy && result?.error && <div role="alert">
        <p className="form-message form-message-error">{messages.projectionError}</p>
        <button type="button" className="button button-secondary" onClick={() => setAttempt((value) => value + 1)}>{messages.retry}</button>
      </div>}
      {result?.data && (result.data.start_year > result.data.end_year
        ? <p>{messages.projectionAfterEnd}</p>
        : !result.data.rows.length ? <p>{messages.projectionEmpty}</p>
          : <ProjectionTable messages={messages} data={result.data} busy={busy || !scenarios} />)}
    </>}
  </section>;
}

export function ProjectionTable({ messages, data, busy = false }: { messages: LocaleMessages; data: Projection; busy?: boolean }) {
  const formatter = new Intl.NumberFormat(messages.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const formatExpense = (amount: number) => formatter.format(-amount || 0);
  const years = Array.from({ length: data.end_year - data.start_year + 1 }, (_, index) => data.start_year + index);
  const currencies = [...new Set(data.rows.map((row) => row.currency))];
  return <div className="panel-scroll cash-flow-scroll" tabIndex={0} role="region" aria-label={messages.projection} aria-busy={busy}>
    {currencies.map((currency) => {
      const rows = data.rows.filter((row) => row.currency === currency)
        .sort((a, b) => a.category_name.localeCompare(b.category_name, messages.language));
      const totals = years.map((_, index) => rows.reduce((sum, row) => sum + row.yearly_amounts[index], 0));
      return <table key={currency} className="cash-flow-table" aria-label={currency}>
        <caption className="projection-currency">{messages.projectionCurrencyValues.replace('{currency}', currency)}</caption>
        <thead><tr><th scope="col">{messages.transactionCategory}</th>
          {years.map((year) => <th key={year} scope="col">{year}</th>)}
        </tr></thead>
        <tbody>{rows.map((row) => <tr key={row.category_id}>
          <th scope="row">{row.category_name}</th>
          {row.yearly_amounts.map((amount, index) => <td key={years[index]}>{formatExpense(amount)}</td>)}
        </tr>)}</tbody>
        <tfoot><tr className="cash-flow-total">
          <th scope="row">{messages.cashFlowExpenseTotal}</th>
          {totals.map((amount, index) => <td key={years[index]}>{formatExpense(amount)}</td>)}
        </tr></tfoot>
      </table>;
    })}
  </div>;
}

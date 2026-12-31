import { useEffect, useId, useRef, useState } from 'react';
import type { LocaleMessages } from '../locales/types';
import { calculateCadExpenses, fetchProjection, fetchScenarios, INCOME_TAX_CATEGORY_ID, projectIncomeSources } from '../lib/projection';
import { supabase } from '../lib/supabaseClient';
import LoadingDialog from './LoadingDialog';
import ScenarioPanel from './ScenarioPanel';
import { saveScenario, scenarioYear } from '../lib/scenarios';
import type { IncomeSource, OneOffExpense, Scenario } from '../lib/scenarioTypes';
import { usePermissions } from '../hooks/usePermissions';
import { useStatusMessage } from '../hooks/useStatusMessages';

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
  const { isWriter } = usePermissions();
  const titleId = useId();
  const scenarioId = useId();
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  useStatusMessage({
    message: saving ? messages.scenarioSaving : saved ? messages.scenarioSaved : null,
    tone: saving ? 'info' : 'success',
    durationSeconds: saving ? undefined : 10,
  });
  const pending = useRef(false);
  const [saveError, setSaveError] = useState('');
  const [editingScenario, setEditingScenario] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [scenarioAttempt, setScenarioAttempt] = useState(0);
  const [scenarios, setScenarios] = useState<{ items: Scenario[]; error: boolean } | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [result, setResult] = useState<{ key: string; data: Projection | null; scenario?: Scenario; error: boolean } | null>(null);
  const selectedScenario = scenarios?.items.find((scenario) => scenario.id === selectedId) ?? scenarios?.items[0];
  const selectedScenarioId = selectedScenario?.id;
  const year = scenarioYear(selectedScenario?.params ?? {});
  const requestKey = `${selectedScenarioId ?? ''}:${year}:${attempt}`;
  const busy = cashFlowAccountIds.length > 0 && !!selectedScenarioId && result?.key !== requestKey;
  const selectScenario = (id: string) => { setSelectedId(id); setSaved(false); setSaveError(''); };
  const reloadScenarios = () => {
    setSaved(false); setSaveError(''); setScenarios(null);
    setScenarioAttempt((value) => value + 1); setAttempt((value) => value + 1);
  };

  async function toggleOneOff(index: number) {
    const scenario = result?.scenario;
    if (!isWriter || busy || result?.error || pending.current || !scenario || scenario.id !== selectedScenarioId) return;
    const expenses = scenario.params.one_off_expenses as OneOffExpense[];
    pending.current = true; setSaving(true); setSaved(false); setSaveError('');
    try {
      const updated = await saveScenario(supabase, scenario, { ...scenario, params: {
        ...scenario.params,
        one_off_expenses: expenses.map((expense, i) => i === index ? { ...expense, enabled: !expense.enabled } : expense),
      } });
      setScenarios((previous) => previous && { ...previous,
        items: previous.items.map((item) => item.id === updated.id ? updated : item) });
      setResult((previous) => previous?.scenario?.id === updated.id ? { ...previous, scenario: updated } : previous);
      setSaved(true);
    } catch (cause) {
      const code = (cause as { code?: string }).code;
      setSaveError(code === '40001' ? messages.scenarioConflict
        : code === '42501' ? messages.scenarioPermissionError : messages.scenarioSaveError);
    } finally { pending.current = false; setSaving(false); }
  }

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
    const scenario = selectedScenario;
    const controller = new AbortController();
    let active = true;
    async function load() {
      try {
        const data = await fetchProjection(supabase, {
          trackedAccountIds: cashFlowAccountIds, scenarioId, year, signal: controller.signal, params: scenario?.params, inflation: scenario?.inflation,
        });
        if (active) setResult({ key: requestKey, data, scenario, error: false });
      } catch {
        if (active) setResult((previous) => ({ key: requestKey, data: previous?.data ?? null, scenario: previous?.scenario, error: true }));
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
          disabled={saving || !scenarios || scenarios.error || !scenarios.items.length}
          onChange={(event) => selectScenario(event.target.value)}>
          {!selectedScenario && <option value="">{scenarios ? messages.projectionNoScenarios : messages.loadingProjection}</option>}
          {scenarios?.items.map((scenario) => <option key={scenario.id} value={scenario.id}>{scenario.name}</option>)}
        </select>
        <button type="button" className="button button-secondary scenario-open-button" aria-haspopup="dialog"
          disabled={saving || !selectedScenario} onClick={(event) => {
            event.currentTarget.focus(); setSaved(false); setEditingScenario(true);
          }}>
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
    {saveError && <div role="alert">
      <p className="form-message form-message-error">{saveError}</p>
      {saveError === messages.scenarioConflict && <button type="button" className="button button-secondary"
        onClick={reloadScenarios}>{messages.scenarioReload}</button>}
    </div>}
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
        : !result.data.rows.length && !(result.scenario?.params.income_sources as IncomeSource[] | undefined)?.length
          && !(result.scenario?.params.one_off_expenses as OneOffExpense[] | undefined)?.some(
          (expense) => expense.year >= result.data!.start_year && expense.year <= result.data!.end_year)
          ? <p>{messages.projectionEmpty}</p>
          : <ProjectionTable messages={messages} data={result.data} busy={busy || !scenarios}
            taxRate={Number(result.scenario?.params.tax_rate ?? 0)}
            incomeSources={(result.scenario?.params.income_sources ?? []) as IncomeSource[]}
            inflation={result.scenario?.inflation ?? 3}
            oneOffExpenses={(result.scenario?.params.one_off_expenses ?? []) as OneOffExpense[]}
            onToggleOneOff={isWriter ? toggleOneOff : undefined}
            toggleDisabled={busy || saving || !scenarios || result.error || result.scenario?.id !== selectedScenarioId} />)}
    </>}
  </section>;
}

export function ProjectionTable({ messages, data, busy = false, oneOffExpenses = [], taxRate = 0,
  incomeSources = [], inflation = 3, onToggleOneOff, toggleDisabled = false }: {
  messages: LocaleMessages; data: Projection; busy?: boolean; oneOffExpenses?: OneOffExpense[];
  taxRate?: number; incomeSources?: IncomeSource[]; inflation?: number;
  onToggleOneOff?: (index: number) => void; toggleDisabled?: boolean;
}) {
  const [hoveredColumn, setHoveredColumn] = useState<{ currency: string; index: number } | null>(null);
  const formatter = new Intl.NumberFormat(messages.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const formatExpense = (amount: number) => formatter.format(-amount || 0);
  const years = Array.from({ length: data.end_year - data.start_year + 1 }, (_, index) => data.start_year + index);
  const expenses = oneOffExpenses.map((expense, index) => ({ ...expense, index }))
    .filter((expense) => expense.year >= data.start_year && expense.year <= data.end_year)
    .sort((a, b) => a.name.localeCompare(b.name, messages.language) || b.amount - a.amount);
  const currencies = [...new Set([...data.rows.map((row) => row.currency), ...(expenses.length || incomeSources.length ? ['CAD'] : [])])].sort();
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate >= 100) {
    return <p role="alert" className="form-message form-message-error">{messages.scenarioTaxInvalid}</p>;
  }
  let incomeRows: { name: string; yearly_amounts: (number | null)[] }[];
  try {
    incomeRows = projectIncomeSources(incomeSources, years, inflation);
  } catch {
    return <p role="alert" className="form-message form-message-error">{messages.projectionError}</p>;
  }
  return <div className="panel-scroll cash-flow-scroll" tabIndex={0} role="region" aria-label={messages.projection} aria-busy={busy}>
    {currencies.map((currency) => {
      let rows = data.rows.filter((row) => row.currency === currency);
      const oneOffs = currency === 'CAD' ? expenses : [];
      let totals: number[];
      if (currency === 'CAD') {
        const calculated = calculateCadExpenses(rows, years, oneOffs, taxRate);
        totals = calculated.totals;
        rows = [...rows.filter((row) => row.category_id !== INCOME_TAX_CATEGORY_ID), {
          category_id: INCOME_TAX_CATEGORY_ID, category_name: messages.projectionIncomeTax,
          currency, yearly_amounts: calculated.taxes,
        }];
      } else {
        totals = years.map((_, index) => rows.reduce((sum, row) => sum + row.yearly_amounts[index], 0));
      }
      rows.sort((a, b) => a.category_name.localeCompare(b.category_name, messages.language));
      const columnClass = (index: number) => hoveredColumn?.currency === currency && hoveredColumn.index === index
        ? 'cash-flow-column-hover' : undefined;
      return <table key={currency} className="cash-flow-table" aria-label={currency}
        onPointerOver={(event) => {
          if (event.pointerType === 'touch' || !(event.target instanceof Element)) return;
          const cell = event.target.closest<HTMLTableCellElement>('th, td');
          if (!cell || cell.closest('table') !== event.currentTarget || event.target.closest('[popover]')) {
            setHoveredColumn(null);
            return;
          }
          const index = cell.cellIndex;
          setHoveredColumn((previous) => previous?.currency === currency && previous.index === index
            ? previous : { currency, index });
        }} onPointerLeave={() => setHoveredColumn(null)} onPointerCancel={() => setHoveredColumn(null)}>
        <caption className="projection-currency">{messages.projectionCurrencyValues.replace('{currency}', currency)}</caption>
        <thead><tr><th scope="col" className={columnClass(0)}>{messages.transactionCategory}</th>
          {years.map((year, index) => <th key={year} scope="col" className={columnClass(index + 1)}>{year}</th>)}
        </tr></thead>
        <tbody>{rows.map((row) => <tr key={row.category_id}>
          <th scope="row" className={columnClass(0)}>{row.category_name}</th>
          {row.yearly_amounts.map((amount, index) => <td key={years[index]} className={columnClass(index + 1)}>{formatExpense(amount)}</td>)}
        </tr>)}
          {oneOffs.map((expense) => <OneOffRow key={expense.index} expense={expense} years={years}
            messages={messages} formatAmount={(amount) => formatter.format(amount)}
            columnClass={columnClass}
            onToggle={onToggleOneOff && (() => onToggleOneOff(expense.index))} disabled={toggleDisabled} />)}
        </tbody>
        <tbody><tr className="cash-flow-total">
          <th scope="row" className={columnClass(0)}>{messages.cashFlowExpenseTotal}</th>
          {totals.map((amount, index) => <td key={years[index]} className={columnClass(index + 1)}>{formatExpense(amount)}</td>)}
        </tr></tbody>
        {currency === 'CAD' && <tbody className="projection-income">
          <tr className="cash-flow-section"><th scope="rowgroup" colSpan={years.length + 1}>{messages.cashFlowIncome}</th></tr>
          <tr className="cash-flow-total">
            <th scope="row" className={columnClass(0)}>{messages.projectionRequiredWithdrawal}</th>
            {totals.map((amount, index) => <td key={years[index]} className={columnClass(index + 1)}>{formatter.format(
              Math.max(0, -amount - incomeRows.reduce((sum, row) => sum + (row.yearly_amounts[index] ?? 0), 0)))}</td>)}
          </tr>
          {incomeRows.map((row, rowIndex) => <tr key={rowIndex}>
            <th scope="row" className={columnClass(0)}>{row.name}</th>
            {row.yearly_amounts.map((amount, index) => <td key={years[index]} className={columnClass(index + 1)}>
              {amount === null ? '' : formatter.format(amount)}
            </td>)}
          </tr>)}
        </tbody>}
      </table>;
    })}
  </div>;
}

function OneOffRow({ expense, years, messages, formatAmount, onToggle, disabled, columnClass }: {
  expense: OneOffExpense; years: number[]; messages: LocaleMessages;
  formatAmount: (amount: number) => string; onToggle?: () => void; disabled: boolean;
  columnClass: (index: number) => string | undefined;
}) {
  const popupId = useId();
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const openPopup = (x: number, y: number) => {
    if (!onToggle || disabled || !popup.current) return;
    const element = popup.current;
    element.showPopover();
    const bounds = element.getBoundingClientRect();
    element.style.left = `${Math.max(8, Math.min(x, window.innerWidth - bounds.width - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(y, window.innerHeight - bounds.height - 8))}px`;
    element.querySelector('input')?.focus();
  };
  const content = (value: string) => expense.enabled ? value : <s>{value}</s>;
  return <tr className="projection-one-off" onContextMenu={(event) => {
    if (!onToggle || disabled) return;
    event.preventDefault(); openPopup(event.clientX, event.clientY);
  }}>
    <th scope="row" className={columnClass(0)}>{onToggle ? <button type="button" ref={trigger} className="projection-one-off-name"
      disabled={disabled} aria-haspopup="dialog" aria-controls={popupId}
      onClick={(event) => {
        const bounds = event.currentTarget.getBoundingClientRect();
        openPopup(bounds.left, bounds.bottom);
      }} onKeyDown={(event) => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          const bounds = event.currentTarget.getBoundingClientRect();
          openPopup(bounds.left, bounds.bottom);
        }
      }}>{content(expense.name)}</button> : content(expense.name)}
      {onToggle && <div id={popupId} ref={popup} popover="auto" className="projection-one-off-popup"
        role="dialog" aria-label={expense.name}>
        <label><input type="checkbox" checked={expense.enabled} disabled={disabled} onChange={() => {
          popup.current?.hidePopover(); trigger.current?.focus({ preventScroll: true }); onToggle();
        }} />{messages.scenarioEnabled}</label>
      </div>}
    </th>
    {years.map((year, index) => <td key={year} className={columnClass(index + 1)}>{expense.year === year ? content(formatAmount(expense.amount)) : ''}</td>)}
  </tr>;
}

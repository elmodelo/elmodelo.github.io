import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { HTMLInputTypeAttribute, Ref } from 'react';
import type { LocaleMessages } from '../locales/types';
import type { Scenario, ScenarioChoices } from '../lib/scenarioTypes';
import { fetchScenarioChoices, saveScenario, scenarioDraft, scenarioInput } from '../lib/scenarios';
import { usePermissions } from '../hooks/usePermissions';
import { supabase } from '../lib/supabaseClient';

interface Props {
  messages: LocaleMessages;
  selected: Scenario;
  onSaved: (scenario: Scenario) => void;
  onReload: () => void;
  onClose: () => void;
}

interface EditorHandle { requestClose: () => void; }

export default function ScenarioPanel(props: Props) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const editor = useRef<EditorHandle>(null);
  const [choices, setChoices] = useState<ScenarioChoices | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const requestClose = () => { if (editor.current) editor.current.requestClose(); else props.onClose(); };
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    void fetchScenarioChoices(supabase, controller.signal).then((data) => {
      if (active) { setChoices(data); setError(false); }
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; controller.abort(); };
  }, [attempt]);
  return <dialog ref={dialog} className="scenario-panel" aria-labelledby={titleId}
    onCancel={(event) => { event.preventDefault(); requestClose(); }}>
    <div className="scenario-heading">
      <h2 id={titleId}>{props.messages.scenarioSettings}</h2>
      <button type="button" className="text-button" aria-label={props.messages.close}
        onClick={requestClose}>×</button>
    </div>
    <div className="scenario-body">
      {error ? <div role="alert">
        <p className="form-message form-message-error">{props.messages.scenarioChoicesError}</p>
        <button className="button button-secondary" type="button" onClick={() => {
          setError(false); setAttempt((value) => value + 1);
        }}>{props.messages.retry}</button>
      </div> : !choices && <p role="status">{props.messages.scenarioLoadingChoices}</p>}
      <ScenarioEditor key={JSON.stringify(props.selected)}
        {...props} ref={editor} choices={choices} />
    </div>
  </dialog>;
}

function Field({ id, label, value, onChange, type = 'number', min, max, step = 'any' }: {
  id: string; label: string; value: string; onChange: (value: string) => void;
  type?: HTMLInputTypeAttribute; min?: string; max?: string; step?: string;
}) {
  return <div className="form-field">
    <label htmlFor={id}>{label}</label>
    <input id={id} type={type} value={value} required min={min} max={max} step={step}
      onChange={(event) => onChange(event.target.value)} />
  </div>;
}

export function ScenarioEditor({ messages, selected, onSaved, onReload, onClose, choices, ref }: Props & {
  choices: ScenarioChoices | null;
  ref?: Ref<EditorHandle>;
}) {
  const id = useId();
  const { isWriter } = usePermissions();
  const [draft, setDraft] = useState(() => scenarioDraft(selected));
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState('');
  const initial = scenarioDraft(selected);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const copying = draft.name.trim() !== selected.name;
  const confirmDiscard = () => !dirty || window.confirm(messages.scenarioDiscard);
  useImperativeHandle(ref, () => ({ requestClose: () => {
    if (!pending.current && confirmDiscard()) onClose();
  } }));
  useEffect(() => {
    if (!dirty || !isWriter) return;
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [dirty, isWriter]);

  return <form aria-busy={saving} onSubmit={async (event) => {
    event.preventDefault();
    if (!isWriter || !choices || pending.current) return;
    if (Number(draft.tax_rate) >= 100) { setError(messages.scenarioTaxInvalid); return; }
    let input;
    try { input = scenarioInput(draft, selected.params); }
    catch { setError(messages.scenarioInvalid); return; }
    pending.current = true; setSaving(true); setError('');
    try {
      const saved = await saveScenario(supabase, selected, input);
      setDraft(scenarioDraft(saved));
      onSaved(saved);
    }
    catch (cause) {
      const code = (cause as { code?: string }).code;
      setError(code === '23505' ? messages.scenarioNameConflict
        : code === '40001' ? messages.scenarioConflict
          : code === '42501' ? messages.scenarioPermissionError
            : code === '22023' ? messages.scenarioInvalid : messages.scenarioSaveError);
    } finally { pending.current = false; setSaving(false); }
  }}>
    <fieldset className="scenario-fields" disabled={!isWriter || saving || !choices}>
      <div className="scenario-grid">
        <Field id={`${id}-name`} label={messages.scenarioName} type="text" value={draft.name}
          onChange={(name) => setDraft({ ...draft, name })} />
        <Field id={`${id}-year`} label={messages.projectionStartYear} min="1" max="9998" step="1" value={draft.year_0}
          onChange={(year_0) => setDraft({ ...draft, year_0 })} />
        <Field id={`${id}-from`} label={messages.scenarioAverageFrom} type="date" min="0001-01-01" max="9998-12-31" value={draft.average_from}
          onChange={(average_from) => setDraft({ ...draft, average_from })} />
        <Field id={`${id}-to`} label={messages.scenarioAverageTo} type="date" min="0001-01-01" max="9998-12-31" value={draft.average_to}
          onChange={(average_to) => setDraft({ ...draft, average_to })} />
        <Field id={`${id}-inflation`} label={messages.scenarioInflation} min="-100" value={draft.inflation}
          onChange={(inflation) => setDraft({ ...draft, inflation })} />
        <Field id={`${id}-return`} label={messages.scenarioReturn} value={draft.rate_of_return.value}
          onChange={(value) => setDraft({ ...draft, rate_of_return: { ...draft.rate_of_return, value } })} />
        <Field id={`${id}-tax`} label={messages.scenarioTax} min="0" max="100" value={draft.tax_rate}
          onChange={(tax_rate) => setDraft({ ...draft, tax_rate })} />
        {Number(draft.tax_rate) >= 100 && <p role="alert" className="form-message form-message-error">{messages.scenarioTaxInvalid}</p>}
      </div>
      <section className="scenario-section" aria-labelledby={`${id}-returns`}>
        <h3 id={`${id}-returns`}>{messages.scenarioAccountReturns}</h3>
        {draft.rate_of_return.accounts.map((entry, index) => <div className="scenario-entry" key={index}>
          <div className="form-field">
            <label htmlFor={`${id}-account-${index}`}>{messages.scenarioAccount}</label>
            <select id={`${id}-account-${index}`} required value={entry.account_id} onChange={(event) => {
              setDraft({ ...draft, rate_of_return: { ...draft.rate_of_return, accounts: draft.rate_of_return.accounts.map((item, i) =>
                i === index ? { ...item, account_id: event.target.value } : item) } });
            }}>
              <option value="">{messages.scenarioChooseAccount}</option>
              {entry.account_id && !choices?.accounts.some((account) => account.id === entry.account_id)
                && <option value={entry.account_id} disabled>{messages.scenarioUnavailableChoice}</option>}
              {choices?.accounts.map((account) => <option key={account.id} value={account.id}
                disabled={draft.rate_of_return.accounts.some((item, i) => i !== index && item.account_id === account.id)}>
                {account.name} ({account.currency})
              </option>)}
            </select>
          </div>
          <Field id={`${id}-rate-${index}`} label={messages.scenarioReturnValue} value={entry.value}
            onChange={(value) => setDraft({ ...draft, rate_of_return: { ...draft.rate_of_return, accounts: draft.rate_of_return.accounts.map((item, i) =>
              i === index ? { ...item, value } : item) } })} />
          <button type="button" className="button button-secondary" aria-label={`${messages.scenarioRemove}: ${messages.scenarioAccount} ${index + 1}`}
            onClick={() => setDraft({ ...draft, rate_of_return: { ...draft.rate_of_return,
              accounts: draft.rate_of_return.accounts.filter((_, i) => i !== index) } })}>{messages.scenarioRemove}</button>
        </div>)}
        <button type="button" className="text-button" onClick={() => setDraft({ ...draft, rate_of_return: { ...draft.rate_of_return,
          accounts: [...draft.rate_of_return.accounts, { account_id: '', value: draft.rate_of_return.value }] } })}>{messages.scenarioAddAccount}</button>
      </section>
      <section className="scenario-section" aria-labelledby={`${id}-baselines`}>
        <h3 id={`${id}-baselines`}>{messages.scenarioExpenseOverrides}</h3>
        {draft.expense_overrides.map((entry, index) => <div className="scenario-entry scenario-override" key={index}>
          <div className="form-field">
            <label htmlFor={`${id}-category-${index}`}>{messages.transactionCategory}</label>
            <select id={`${id}-category-${index}`} required value={entry.category_id} onChange={(event) => {
              setDraft({ ...draft, expense_overrides: draft.expense_overrides.map((item, i) =>
                i === index ? { ...item, category_id: event.target.value } : item) });
            }}>
              <option value="">{messages.scenarioChooseCategory}</option>
              {entry.category_id && !choices?.categories.some((category) => category.id === entry.category_id)
                && <option value={entry.category_id} disabled>{messages.scenarioUnavailableChoice}</option>}
              {choices?.categories.map((category) => <option key={category.id} value={category.id}
                disabled={draft.expense_overrides.some((item, i) => i !== index && item.category_id === category.id)}>{category.name}</option>)}
            </select>
          </div>
          <Field id={`${id}-override-year-${index}`} label={messages.scenarioOverrideStartYear} min="1" max="9998" step="1" value={entry.start_year}
            onChange={(start_year) => setDraft({ ...draft, expense_overrides: draft.expense_overrides.map((item, i) =>
              i === index ? { ...item, start_year } : item) })} />
          <Field id={`${id}-baseline-${index}`} label={messages.scenarioOverrideValue} min="0" value={entry.value}
            onChange={(value) => setDraft({ ...draft, expense_overrides: draft.expense_overrides.map((item, i) =>
              i === index ? { ...item, value } : item) })} />
          <button type="button" className="button button-secondary" aria-label={`${messages.scenarioRemove}: ${messages.transactionCategory} ${index + 1}`}
            onClick={() => setDraft({ ...draft, expense_overrides: draft.expense_overrides.filter((_, i) => i !== index) })}>{messages.scenarioRemove}</button>
        </div>)}
        <button type="button" className="text-button" onClick={() => setDraft({ ...draft,
          expense_overrides: [...draft.expense_overrides, { category_id: '', value: '', start_year: draft.year_0 }] })}>{messages.scenarioAddOverride}</button>
      </section>
      <section className="scenario-section" aria-labelledby={`${id}-oneoffs`}>
        <h3 id={`${id}-oneoffs`}>{messages.scenarioOneOffs}</h3>
        {draft.one_off_expenses.map((entry, index) => <div className="scenario-entry scenario-oneoff" key={index}>
          <Field id={`${id}-expense-name-${index}`} label={messages.scenarioExpenseName} type="text" value={entry.name}
            onChange={(name) => setDraft({ ...draft, one_off_expenses: draft.one_off_expenses.map((item, i) => i === index ? { ...item, name } : item) })} />
          <Field id={`${id}-expense-year-${index}`} label={messages.scenarioExpenseYear} min="1" max="9998" step="1" value={entry.year}
            onChange={(year) => setDraft({ ...draft, one_off_expenses: draft.one_off_expenses.map((item, i) => i === index ? { ...item, year } : item) })} />
          <Field id={`${id}-expense-amount-${index}`} label={messages.scenarioExpenseAmount} min="0" value={entry.amount}
            onChange={(amount) => setDraft({ ...draft, one_off_expenses: draft.one_off_expenses.map((item, i) => i === index ? { ...item, amount } : item) })} />
          <label className="preferences-option" htmlFor={`${id}-expense-enabled-${index}`}>
            <input id={`${id}-expense-enabled-${index}`} type="checkbox" checked={entry.enabled} onChange={(event) => setDraft({ ...draft,
              one_off_expenses: draft.one_off_expenses.map((item, i) => i === index ? { ...item, enabled: event.target.checked } : item) })} />{messages.scenarioEnabled}
          </label>
          <button type="button" className="button button-secondary" aria-label={`${messages.scenarioRemove}: ${messages.scenarioExpenseName} ${index + 1}`}
            onClick={() => setDraft({ ...draft, one_off_expenses: draft.one_off_expenses.filter((_, i) => i !== index) })}>{messages.scenarioRemove}</button>
        </div>)}
        <button type="button" className="text-button" onClick={() => setDraft({ ...draft, one_off_expenses: [...draft.one_off_expenses,
          { name: '', year: draft.year_0, amount: '', enabled: true }] })}>{messages.scenarioAddOneOff}</button>
      </section>
      <section className="scenario-section scenario-income-sources" aria-labelledby={`${id}-income`}>
        <h3 id={`${id}-income`}>{messages.scenarioIncomeSources}</h3>
        <p className="scenario-help">{messages.scenarioIncomeHelp}</p>
        {draft.income_sources.map((entry, index) => <div className="scenario-entry scenario-income-source" key={index}>
          <Field id={`${id}-income-name-${index}`} label={messages.scenarioIncomeName} type="text" value={entry.name}
            onChange={(name) => setDraft({ ...draft, income_sources: draft.income_sources.map((item, i) =>
              i === index ? { ...item, name } : item) })} />
          <Field id={`${id}-income-amount-${index}`} label={messages.scenarioIncomeAmount} min="0" value={entry.amount}
            onChange={(amount) => setDraft({ ...draft, income_sources: draft.income_sources.map((item, i) =>
              i === index ? { ...item, amount } : item) })} />
          <Field id={`${id}-income-base-year-${index}`} label={messages.scenarioIncomeBaseYear} min="1" max="9998" step="1" value={entry.base_year}
            onChange={(base_year) => setDraft({ ...draft, income_sources: draft.income_sources.map((item, i) =>
              i === index ? { ...item, base_year } : item) })} />
          <Field id={`${id}-income-start-year-${index}`} label={messages.scenarioIncomeStartYear} min={entry.base_year || '1'} max="9998" step="1" value={entry.start_year}
            onChange={(start_year) => setDraft({ ...draft, income_sources: draft.income_sources.map((item, i) =>
              i === index ? { ...item, start_year } : item) })} />
          <button type="button" className="button button-secondary" aria-label={`${messages.scenarioRemove}: ${messages.scenarioIncomeName} ${index + 1}`}
            onClick={() => setDraft({ ...draft, income_sources: draft.income_sources.filter((_, i) => i !== index) })}>{messages.scenarioRemove}</button>
        </div>)}
        <button type="button" className="text-button" onClick={() => setDraft({ ...draft,
          income_sources: [...draft.income_sources, { name: '', amount: '', base_year: draft.year_0, start_year: draft.year_0 }] })}>{messages.scenarioAddIncomeSource}</button>
      </section>
      <section className="scenario-section" aria-labelledby={`${id}-drawdown`}>
        <h3 id={`${id}-drawdown`}>{messages.scenarioDrawdown}</h3>
        <p>{messages.scenarioDrawdownHelp}</p>
      </section>
    </fieldset>
    <p className="scenario-help">{messages.scenarioDeferredHelp}</p>
    {error && <div role="alert">
      <p className="form-message form-message-error">{error}</p>
      {error === messages.scenarioConflict && <button type="button" className="button button-secondary" disabled={saving}
        onClick={() => { if (confirmDiscard()) onReload(); }}>{messages.scenarioReload}</button>}
    </div>}
    {isWriter && <div className="scenario-actions">
      <button type="button" className="button button-secondary" disabled={saving}
        onClick={onClose}>{messages.cancel}</button>
      <button type="submit" className="button button-primary" disabled={saving || !choices || !dirty}>
        {saving ? messages.scenarioSaving : copying ? messages.scenarioSave : messages.scenarioSaveChanges}
      </button>
    </div>}
  </form>;
}

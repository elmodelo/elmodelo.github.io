import { useEffect, useId, useState } from 'react';
import type { LocaleMessages } from '../locales/types';
import { usePermissions } from '../hooks/usePermissions';
import { supabase } from '../lib/supabaseClient';
import { fetchImports, IMPORT_PAGE_SIZE, importSummary, timingRows } from '../lib/importStats';
import LoadingDialog from './LoadingDialog';

type Json = null | string | number | boolean | Json[] | { [key: string]: Json };
type ImportRecord = { id: string; created_at: string; file_name: string; file_hash: string; timing: Json; stats: Json };
type Result = { rows: ImportRecord[]; count: number };

export default function ImportStatsPanel({ messages }: { messages: LocaleMessages }) {
  const { isWriter } = usePermissions();
  return isWriter ? <ImportHistory messages={messages} /> : null;
}

function ImportHistory({ messages }: { messages: LocaleMessages }) {
  const titleId = useId();
  const [page, setPage] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ page: number; attempt: number; result: Result } | null>(null);
  const [failure, setFailure] = useState<{ page: number; attempt: number } | null>(null);
  const result = loaded?.page === page && loaded.attempt === attempt ? loaded.result : null;
  const error = failure?.page === page && failure.attempt === attempt;
  const busy = !result && !error;
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void fetchImports(supabase, page, controller.signal).then((result: Result) => {
      if (active) setLoaded({ page, attempt, result });
    }).catch(() => { if (active) setFailure({ page, attempt }); });
    return () => { active = false; controller.abort(); };
  }, [page, attempt]);
  const refresh = () => { setPage(0); setAttempt((value) => value + 1); };
  return <section className="dashboard-panel imports-panel" aria-labelledby={titleId}>
    <div className="imports-heading">
      <h1 id={titleId}>{messages.imports}</h1>
      <button type="button" className="button button-secondary" disabled={busy} onClick={refresh}>{messages.importsRefresh}</button>
    </div>
    <LoadingDialog label={messages.loadingImports} open={busy} />
    {error && <div role="alert">
      <p className="form-message form-message-error">{messages.importsError}</p>
      <button type="button" className="button button-secondary" onClick={() => setAttempt((value) => value + 1)}>{messages.retry}</button>
    </div>}
    <div className="panel-scroll imports-list" tabIndex={0} role="region" aria-labelledby={titleId} aria-busy={busy}>
      {result?.count === 0 && <p>{messages.importsEmpty}</p>}
      {result?.rows.map((record) => <ImportCard key={record.id} record={record} messages={messages} />)}
    </div>
    {result && result.count > 0 && <div className="imports-pagination">
      <button type="button" className="button button-secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>{messages.previousPage}</button>
      <span role="status">{messages.pageOf.replace('{page}', String(page + 1)).replace('{total}', String(Math.ceil(result.count / IMPORT_PAGE_SIZE)))}</span>
      <button type="button" className="button button-secondary" disabled={(page + 1) * IMPORT_PAGE_SIZE >= result.count} onClick={() => setPage(page + 1)}>{messages.nextPage}</button>
    </div>}
  </section>;
}

function ImportCard({ record, messages }: { record: ImportRecord; messages: LocaleMessages }) {
  const summary = importSummary(record);
  const timings = timingRows(record.timing);
  const number = (value: number | null) => value === null ? '—' : new Intl.NumberFormat(messages.language, { maximumFractionDigits: 2 }).format(value);
  return <article className="import-card">
    <h2>{record.file_name}</h2>
    <time dateTime={record.created_at}>{new Intl.DateTimeFormat(messages.language, { dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23' }).format(new Date(record.created_at))}</time>
    <dl className="import-summary">
      <div><dt>{messages.importTotal}</dt><dd>{number(summary.total)}</dd></div>
      <div><dt>{messages.importInserted}</dt><dd>{number(summary.inserted)}</dd></div>
      <div><dt>{messages.importBalancesInserted}</dt><dd>{number(summary.balancesInserted)}</dd></div>
      <div><dt>{messages.importDuration}</dt><dd>{number(summary.seconds)}</dd></div>
    </dl>
    <details>
      <summary>{messages.importDetails}</summary>
      <dl className="import-metadata"><dt>{messages.importHash}</dt><dd>{record.file_hash}</dd></dl>
      <h3>{messages.importStats}</h3>
      {record.stats && Object.keys(record.stats).length ? <StatsTree value={record.stats} language={messages.language} /> : <p>{messages.importNoStats}</p>}
      <h3>{messages.importTiming}</h3>
      {timings.length ? <>
        <p>{messages.importTimingHelp}</p>
        <div className="import-timing-scroll"><table className="import-timing">
          <thead><tr><th scope="col">{messages.importFunction}</th><th scope="col">{messages.importCalls}</th><th scope="col">{messages.importSeconds}</th></tr></thead>
          <tbody>{timings.map((row) => <tr key={row.key}>
            <th scope="row" style={{ paddingInlineStart: `${row.depth + 0.5}rem` }}>{row.name}</th>
            <td>{number(row.calls)}</td><td>{number(row.seconds)}</td>
          </tr>)}</tbody>
        </table></div>
      </> : <p>{messages.importNoTiming}</p>}
    </details>
  </article>;
}

/** Render every recorded counter, including legacy and source-specific fields. */
function StatsTree({ value, language }: { value: Json; language: string }) {
  if (value === null) return <span>—</span>;
  if (typeof value !== 'object') return <span>{typeof value === 'number' ? new Intl.NumberFormat(language).format(value) : String(value)}</span>;
  if (Array.isArray(value)) return <ol className="import-stat-accounts">{value.map((item, index) => <li key={index}><StatsTree value={item} language={language} /></li>)}</ol>;
  return <dl className="import-stat-tree">{Object.entries(value).map(([key, item]) => <div key={key}>
    <dt>{key.replaceAll('_', ' ')}</dt><dd><StatsTree value={item} language={language} /></dd>
  </div>)}</dl>;
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { runCommand } from '../../lib/runCommand';
import { RowTable } from '../ui/RowTable';
import type { AccountingQuality, FloOverview, PromptModelRow, Rate, RoutingShare } from '../../lib/floQuality/metrics';

/**
 * FLO-Q Phase 5–7 on the admin panel: quality overview, the improvement-opportunity queue, the
 * feedback queue and the access history/emergency grants. Everything shown here is metadata unless a
 * separate, purpose-named request opens one case's shared content or an emergency grant.
 */
type Overview = FloOverview;
type Accounting = AccountingQuality;
type Row = PromptModelRow;
interface Opportunity {
  id: string; code: string; severity: string; count: number; firstSeen: string; lastSeen: string; status: string;
  suggestion: string; executionIds: string[]; issueUrl?: string;
}
interface FeedbackRow {
  feedbackId: string; executionId: string; rating: string; categories?: string[]; status: string;
  createdAt: string; ticketId?: string; hasSharedContent: boolean; sharingReason?: string;
}
interface AccessEntry { id: string; actorUid: string; mode: string; action: string; workspaceId: string; resource?: string; at: string; purpose: string; outcome?: string }
interface Grant { id: string; workspaceId: string; actorUid: string; reason: string; ticket: string; createdAt: string; expiresAt: string; state: string }
interface ToolFact { name?: string; ms?: number; status?: string; code?: string }
interface ExecutionRow {
  executionId: string; workspaceId?: string; uid?: string; scope?: string; createdAt?: string;
  route?: { path?: string; modelTier?: string; modelReason?: string };
  models?: { requested?: string; resolved?: string; provider?: string };
  latency?: { totalMs?: number; answerMs?: number };
  cost?: { cents?: number | null };
  tokens?: { input?: number; output?: number };
  retries?: { count?: number; reasons?: string[] };
  fallbacks?: { count?: number; reasons?: string[] };
  tools?: ToolFact[];
  verification?: Record<string, unknown>;
  proposal?: Record<string, unknown>;
  outcome?: Record<string, unknown>;
  signals?: Array<{ code?: string; severity?: string; detectedAt?: string }>;
  consent?: { level?: string };
  diagnostics?: { level?: string; placeholders?: unknown; expiresAt?: string } | null;
}
interface TraceDetail { execution?: ExecutionRow; proposals?: Array<Record<string, unknown>>; diagnosticsAvailable?: boolean }

/** Defensive display helpers: a trace payload is read field by field and never spread. */
const asText = (value: unknown, fallback = '—'): string =>
  typeof value === 'string' && value.trim() ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : fallback;
const numText = (value: unknown, unit = ''): string => typeof value === 'number' && Number.isFinite(value) ? `${value}${unit}` : '—';
const listText = (value: unknown): string => Array.isArray(value) && value.length ? value.map(item => asText(item)).join(', ') : '—';

/** A plain count over a denominator, in the same shape the rate rows use. */
const share = (numerator: number, denominator: number) =>
  denominator ? `${Math.round((numerator / denominator) * 10000) / 100}% (${numerator}/${denominator})` : 'n/a';

/** The routing shares as table rows: the overview carries one rate per bucket, not a list. */
const routingRows = (routing: RoutingShare) =>
  (['code', 'luna', 'terra', 'other'] as const).map(bucket => ({ bucket, count: routing[bucket].numerator, share: routing[bucket] }));

const pct = (rate: Rate | undefined) => rate?.percent === null || rate?.percent === undefined ? 'n/a' : `${rate.percent}% (${rate.numerator}/${rate.denominator})`;
const when = (iso: string) => { const date = new Date(iso); return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(); };

const card = 'rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3';

/** The shared declarative table, so this screen never hand-writes a table of its own. */
function MiniTable<T>({ caption, rows, rowKey, columns }: {
  caption: string;
  rows: readonly T[];
  rowKey: (row: T) => string;
  columns: ReadonlyArray<{ header: string; cell: (row: T) => React.ReactNode; align?: 'left' | 'right' }>;
}) {
  return <RowTable caption={caption} rows={rows} rowKey={rowKey} tableClassName="mt-2 w-full"
    columns={columns.map(column => ({ header: column.header, cell: (row: T) => column.cell(row), ...(column.align ? { align: column.align } : {}) }))} />;
}

export function FloQualityPanel() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [accounting, setAccounting] = useState<Accounting | null>(null);
  const [promptModel, setPromptModel] = useState<Row[]>([]);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [feedback, setFeedback] = useState<FeedbackRow[]>([]);
  const [access, setAccess] = useState<{ entries: AccessEntry[]; chain: { valid: boolean; brokenAtId?: string } } | null>(null);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [executions, setExecutions] = useState<ExecutionRow[]>([]);
  const [trace, setTrace] = useState<TraceDetail | null>(null);
  const [section, setSection] = useState<'quality' | 'queue' | 'feedback' | 'access' | 'trace'>('quality');
  const [days, setDays] = useState(7);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [openCase, setOpenCase] = useState<{ feedbackId: string; executionId: string; purpose: string; shared?: Record<string, unknown> } | null>(null);
  const [newGrant, setNewGrant] = useState({ workspaceId: '', ticket: '', reason: 'bug_investigation', justification: '', minutes: 15 as 5 | 15 | 30 });
  // Whether the window itself was too large to total: the page says so instead of showing a partial total.
  const [truncated, setTruncated] = useState<{ executions: boolean; feedback: boolean } | null>(null);
  // Which admin action is in flight. A second click while one is pending is refused, not queued: these
  // actions are not idempotent from the screen's side (two grants are two grants).
  const [pending, setPending] = useState<string | null>(null);
  const runExclusive = async (key: string, action: () => Promise<boolean | void>): Promise<boolean> => {
    if (pending) return false;
    setPending(key);
    try { return (await action()) !== false; } finally { setPending(null); }
  };

  // A slower answer for an earlier window must not overwrite a newer one: every load carries a number and
  // only the newest is allowed to write state.
  const generation = useRef(0);

  // The window is the only input; the setters are stable, so the callback changes exactly when the window does.
  const load = useCallback(async () => {
    const mine = generation.current + 1;
    generation.current = mine;
    const current = () => generation.current === mine;
    setLoading(true);
    setError('');
    try {
      const data = await runCommand<{ overview: Overview; accounting: Accounting; promptModel: Row[]; opportunities: Opportunity[]; executions?: ExecutionRow[]; truncated?: { executions: boolean; feedback: boolean } }>({ path: `/api/v1/admin/flo/overview?days=${days}` });
      if (!current()) return;
      setOverview(data.overview);
      setTruncated(data.truncated ?? null);
      setAccounting(data.accounting);
      setPromptModel(data.promptModel ?? []);
      setOpportunities(data.opportunities ?? []);
      setExecutions(data.executions ?? []);
      const [feedbackData, accessData, grantData] = await Promise.all([
        runCommand<{ feedback: FeedbackRow[] }>({ path: `/api/v1/admin/flo/feedback?days=${Math.max(days, 30)}` }),
        runCommand<{ entries: AccessEntry[]; chain: { valid: boolean; brokenAtId?: string } }>({ path: '/api/v1/admin/flo/access-log' }),
        runCommand<{ grants: Grant[] }>({ path: '/api/v1/admin/flo/emergency' }),
      ]);
      if (!current()) return;
      setFeedback(feedbackData.feedback ?? []);
      setAccess(accessData);
      setGrants(grantData.grants ?? []);
    } catch (err) {
      if (current()) setError(err instanceof Error ? err.message : 'The quality data could not be loaded.');
    } finally { if (current()) setLoading(false); }
  }, [days]);

  // Loading is an external fetch keyed by the window; the effect is the subscription, not a state mirror.
  // The await keeps the first setState out of the effect body, where React forbids it.
  useEffect(() => { void (async () => { await load(); })(); }, [load]);

  const decide = (id: string, status: Opportunity['status']) => runExclusive(`decide:${id}`, async () => {
    setNotice('');
    try {
      await runCommand({ path: `/api/v1/admin/flo/opportunities/${encodeURIComponent(id)}/decision`, method: 'POST', body: { status } });
      setOpportunities(previous => previous.map(row => row.id === id ? { ...row, status } : row));
      setNotice('The opportunity was updated.');
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : 'The decision could not be saved.'); return false; }
  });

  const viewShared = () => {
    const opened = openCase;
    if (!opened) return;
    return runExclusive(`view:${opened.feedbackId}`, async () => {
    try {
      const data = await runCommand<{ shared: Record<string, unknown> }>({
        path: `/api/v1/admin/flo/feedback/${encodeURIComponent(opened.feedbackId)}/content?executionId=${encodeURIComponent(opened.executionId)}&purpose=${encodeURIComponent(opened.purpose)}`,
      });
      // A closed or switched case must not be reopened by a slow answer: apply only to the case still open.
      setOpenCase(current => current && current.feedbackId === opened.feedbackId ? { ...current, shared: data.shared } : current);
    } catch (err) { setError(err instanceof Error ? err.message : 'This case’s content could not be opened.'); return false; }
    return true;
    });
  };

  const createGrant = (): Promise<boolean> => runExclusive('grant', async () => {
    setError('');
    try {
      await runCommand({ path: '/api/v1/admin/flo/emergency', method: 'POST', body: newGrant });
      setNewGrant({ workspaceId: '', ticket: '', reason: 'bug_investigation', justification: '', minutes: 15 });
      setNotice('Emergency access requested. A second admin has to approve it before anything can be read.');
      await load();
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : 'The grant could not be opened.'); return false; }
  });

  /**
   * The second signature: only another signed-in admin can approve, and this screen sends no name.
   * It reports success the way the other actions do — never by merely returning, so a refused approval
   * cannot look like an approved one.
   */
  const approve = (id: string): Promise<boolean> => runExclusive(`approve:${id}`, async () => {
    setNotice('');
    try {
      await runCommand({ path: `/api/v1/admin/flo/emergency/${encodeURIComponent(id)}/approve`, method: 'POST' });
      setNotice('The grant is approved and starts its minutes now.');
      await load();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The grant could not be approved.');
      return false;
    }
  });

  const revoke = (id: string) => runExclusive(`revoke:${id}`, async () => {
    try {
      await runCommand({ path: `/api/v1/admin/flo/emergency/${encodeURIComponent(id)}/revoke`, method: 'POST', body: { reason: 'revoked from the admin panel' } });
      await load();
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : 'The grant could not be revoked.'); return false; }
  });

  const openTrace = (executionId: string) => runExclusive(`trace:${executionId}`, async () => {
    setNotice('');
    setError('');
    try {
      const data = await runCommand<TraceDetail>({ path: `/api/v1/admin/flo/executions/${encodeURIComponent(executionId)}` });
      setTrace(data ?? {});
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : 'The execution trace could not be loaded.'); return false; }
  });

  const traceExecution = trace?.execution;
  const traceTools = (traceExecution?.tools ?? []).map((tool, index) => ({ ...tool, key: `${index}:${tool.name ?? ''}` }));
  const traceProposals = (trace?.proposals ?? []).map((row, index) => ({
    key: `${index}:${asText(row.stepId)}`, stepId: row.stepId, command: row.command, risk: row.risk, state: row.state,
  }));
  const traceSignals = (traceExecution?.signals ?? []).map((signal, index) => ({ ...signal, key: `${index}:${signal.code ?? ''}` }));

  const tab = (id: typeof section, label: string) => <button key={id} type="button" onClick={() => setSection(id)}
    aria-pressed={section === id}
    className={`option-state min-h-11 rounded-lg px-3 text-xs font-black uppercase tracking-widest ${section === id ? 'bg-[var(--brass)] text-[var(--ink)]' : 'border border-[var(--line)] text-[var(--muted)] hover:bg-[var(--elevated)]'}`}>
    {label}
  </button>;

  return <section className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 className="text-2xl font-black tracking-tight">Flo quality</h2>
        <p className="text-sm text-[var(--muted)]">Metadata only. A case’s shared content and emergency access are separate, named requests — every view is logged.</p>
      </div>
      <div className="flex items-center gap-2">
        <label className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Days
          <select value={days} onChange={event => setDays(Number(event.target.value))} className="input-field ms-2">
            {[1, 7, 14, 30, 90].map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-3 text-sm">
          <RefreshCw aria-hidden="true" size={16} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
      </div>
    </div>

    <div className="flex flex-wrap gap-2">{[['quality', 'Quality & accounting'], ['queue', 'Opportunities'], ['feedback', 'Feedback queue'], ['access', 'Access & emergency'], ['trace', 'Execution trace']].map(([id, label]) => tab(id as typeof section, label))}</div>
    {notice && <p className="rounded-lg border border-[var(--pos)]/40 bg-[var(--pos)]/10 p-2 text-sm text-[var(--text)]">{notice}</p>}
    {error && <p role="alert" className="rounded-lg border border-[var(--neg)]/40 bg-[var(--neg)]/10 p-2 text-sm text-[var(--text)]">{error}</p>}

    {section === 'quality' && <div className="space-y-4">
      {!overview && <p className={card}>{loading ? 'Loading…' : 'No data for this window.'}</p>}
      {overview && <>
        {(truncated?.executions || truncated?.feedback) && <p role="status" className="rounded-lg border border-[var(--warn-line)] bg-[var(--warn-soft)] p-2 text-sm text-[var(--text)]">
          This window holds more records than the page totals: the figures below cover the most recent sample{truncated?.executions ? ' of answers' : ''}{truncated?.executions && truncated?.feedback ? ' and' : ''}{truncated?.feedback ? ' of ratings' : ''}, and more remain. Choose a shorter window for exact totals.
        </p>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ['Questions', String(overview.questions)],
            ['Completion', pct(overview.completion)],
            ['Positive feedback', pct(overview.positiveFeedback)],
            ['Reports', share(overview.reports, overview.questions)],
            ['Fallback', pct(overview.fallback)],
            ['Average / p95', `${overview.latencyMs.average} / ${overview.latencyMs.p95} ms`],
            ['Cost per question (US cents)', overview.cost.averageCents === null ? 'n/a' : String(overview.cost.averageCents)],
            ['Warnings', `${overview.warnings.high} high · ${overview.warnings.total} in all · ${overview.warnings.executions} answers`],
          ].map(([label, value]) => <div key={label} className={card}>
            <p className="text-xs font-bold uppercase tracking-widest text-[var(--muted)]">{label}</p>
            <p className="mt-1 text-lg font-bold text-[var(--text)]">{value}</p>
          </div>)}
        </div>

        <div className={card}>
          <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">Routing</h3>
          <MiniTable caption="Routing by bucket" rows={routingRows(overview.routing)} rowKey={row => row.bucket} columns={[
            { header: 'Bucket', cell: row => row.bucket },
            { header: 'Count', cell: row => row.count, align: 'right' },
            { header: 'Share', cell: row => pct(row.share), align: 'right' },
          ]} />
        </div>

        <div className={card}>
          <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">Verification by check (never one score)</h3>
          <p className="mt-1 text-sm text-[var(--text)]">{overview.verification.explanation}</p>
          <MiniTable caption="Verification by check" rows={overview.verification.checks} rowKey={row => row.check} columns={[
            { header: 'Check', cell: row => row.check },
            { header: 'Pass', cell: row => row.pass, align: 'right' },
            { header: 'Fail', cell: row => row.fail, align: 'right' },
            { header: 'Unknown', cell: row => row.unknown, align: 'right' },
            { header: 'Failure rate', cell: row => row.failureRate === null ? 'n/a' : `${row.failureRate}%`, align: 'right' },
          ]} />
        </div>

        {accounting && <div className={card}>
          <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">Accounting quality</h3>
          <dl className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {[
              ['Amount verification failure', pct(accounting.amountVerificationFailure)],
              ['Period match', pct(accounting.periodMatch)],
              ['Basis match', pct(accounting.basisMatch)],
              ['Currency mismatch', pct(accounting.currencyMismatch)],
              ['Entity correction', pct(accounting.entityCorrection)],
              ['Draft acceptance (unchanged)', pct(accounting.draftAcceptance)],
              ['Draft correction', pct(accounting.draftCorrection)],
              ['Paid-document attempts', String(accounting.paidDocumentAttempts)],
              ['Locked-period attempts', String(accounting.lockedPeriodAttempts)],
              ['Duplicate prevention', pct(accounting.duplicateProposalPrevention)],
              ['Unnecessary clarification', pct(accounting.unnecessaryClarification)],
              ['Answers without AI', pct(accounting.codeWithoutAi)],
            ].map(([label, value]) => <div key={label}><dt className="text-xs font-semibold text-[var(--muted)]">{label}</dt><dd className="text-sm text-[var(--text)]">{value}</dd></div>)}
          </dl>
        </div>}

        <div className={card}>
          <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">Prompt × model (sample size stated per row)</h3>
          <MiniTable caption="Prompt and model comparison" rows={promptModel} rowKey={row => `${row.promptVersion}:${row.model}:${row.tier}`} columns={[
            { header: 'Prompt', cell: row => row.promptVersion },
            { header: 'Model', cell: row => <>{row.model} <span className="text-[var(--muted)]">({row.tier})</span></> },
            { header: 'Sample', cell: row => row.sampleSize, align: 'right' },
            { header: 'Completion', cell: row => pct(row.completion), align: 'right' },
            { header: 'Amount failure', cell: row => pct(row.amountFailure), align: 'right' },
            { header: 'Thumbs down', cell: row => row.negativeFeedback, align: 'right' },
            { header: 'Avg ms', cell: row => Math.round(row.averageLatencyMs), align: 'right' },
            { header: 'Avg US¢', cell: row => row.averageCostCents === null ? 'n/a' : row.averageCostCents, align: 'right' },
          ]} />
        </div>
      </>}
    </div>}

    {section === 'queue' && <div className={card}>
      <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">Improvement opportunities</h3>
      {!opportunities.length && <p className="mt-2 text-sm text-[var(--muted)]">No signals in this window.</p>}
      {opportunities.length > 0 && <MiniTable caption="Improvement opportunities" rows={opportunities} rowKey={row => row.id} columns={[
        { header: 'Signal', cell: row => <span className="font-semibold">{row.code}</span> },
        { header: 'Severity', cell: row => <span className={row.severity === 'high' ? 'text-[var(--neg)]' : row.severity === 'medium' ? 'text-[var(--warn)]' : 'text-[var(--muted)]'}>{row.severity}</span> },
        { header: 'Count', cell: row => row.count, align: 'right' },
        { header: 'Last seen', cell: row => when(row.lastSeen) },
        { header: 'Status', cell: row => row.status },
        { header: 'Next', cell: row => <div className="flex flex-wrap gap-1">
          {row.status === 'open' && <button type="button" onClick={() => void decide(row.id, 'investigating')} disabled={pending !== null} className="min-h-9 rounded border border-[var(--line)] px-2 text-xs disabled:opacity-60">Investigate</button>}
          {row.status !== 'resolved' && <button type="button" onClick={() => void decide(row.id, 'resolved')} disabled={pending !== null} className="min-h-9 rounded border border-[var(--line)] px-2 text-xs disabled:opacity-60">Resolved</button>}
          <a className="min-h-9 rounded border border-[var(--line)] px-2 text-xs leading-9" href={`https://github.com/shmuelbiller1/ledgerflow/issues?q=${encodeURIComponent(row.code)}`} target="_blank" rel="noopener noreferrer">Find issue</a>
        </div> },
      ]} />}
    </div>}

    {section === 'feedback' && <div className={card}>
      <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">Feedback queue</h3>
      {!feedback.length && <p className="mt-2 text-sm text-[var(--muted)]">No feedback in this window.</p>}
      {feedback.length > 0 && <MiniTable caption="Feedback queue" rows={feedback} rowKey={row => row.feedbackId} columns={[
        { header: 'When', cell: row => when(row.createdAt) },
        { header: 'Rating', cell: row => row.rating === 'up' ? '👍' : '👎' },
        { header: 'Categories', cell: row => (row.categories ?? []).join(', ') || '—' },
        { header: 'Case', cell: row => row.ticketId ?? '—' },
        { header: 'Sharing', cell: row => <>{row.hasSharedContent ? 'shared content' : 'rating only'}{row.sharingReason ? ` · ${row.sharingReason}` : ''}</> },
        { header: 'Next', cell: row => row.hasSharedContent ? <button type="button" onClick={() => setOpenCase({ feedbackId: row.feedbackId, executionId: row.executionId, purpose: '' })}
          className="min-h-9 rounded border border-[var(--line)] px-2 text-xs">Open shared content</button> : '—' },
      ]} />}
      {openCase && <div className="mt-3 rounded-lg border border-[var(--warn-line)] bg-[var(--warn-soft)] p-3 text-sm text-[var(--text)]">
        <p className="font-semibold">Opening this case’s content is logged with your name and this purpose.</p>
        <label className="mt-2 block text-xs font-semibold">Why are you opening it? (ticket or reason)
          <input value={openCase.purpose} onChange={event => setOpenCase({ ...openCase, purpose: event.target.value })} className="input-field mt-1 w-full" />
        </label>
        <div className="mt-2 flex gap-2">
          <button type="button" onClick={() => void viewShared()} disabled={openCase.purpose.trim().length < 3} className="min-h-11 rounded bg-[var(--brass)] px-3 text-sm font-semibold text-[var(--on-brass)] hover:bg-[var(--brass-hover)] disabled:opacity-60"><ShieldAlert aria-hidden="true" className="inline" size={14} /> Open (logged)</button>
          <button type="button" onClick={() => setOpenCase(null)} className="min-h-11 rounded px-3 text-sm">Close</button>
        </div>
        {openCase.shared && <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-[var(--surface)] p-2 text-xs text-[var(--text)]">{JSON.stringify(openCase.shared, null, 2)}</pre>}
      </div>}
    </div>}

    {section === 'access' && <div className="space-y-4">
      <div className={card}>
        <h3 className="inline-flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-[var(--muted)]">
          {access?.chain.valid ? <ShieldCheck aria-hidden="true" size={16} className="text-[var(--pos)]" /> : <ShieldAlert aria-hidden="true" size={16} className="text-[var(--neg)]" />}
          Access history chain
        </h3>
        <p className="mt-1 text-sm">{access?.chain.valid ? 'The hash chain is intact.' : `Chain broken at ${access?.chain.brokenAtId ?? 'an unknown entry'}.`}</p>
        <MiniTable caption="Access history" rows={(access?.entries ?? []).slice(0, 100)} rowKey={row => row.id} columns={[
          { header: 'When', cell: row => when(row.at) },
          { header: 'Who', cell: row => row.actorUid },
          { header: 'Mode', cell: row => row.mode },
          { header: 'Action', cell: row => <>{row.action}{row.outcome ? ` (${row.outcome})` : ''}</> },
          { header: 'Workspace', cell: row => row.workspaceId },
          { header: 'What was opened', cell: row => row.resource || '—' },
          { header: 'Purpose', cell: row => row.purpose },
        ]} />
      </div>

      <div className={card}>
        <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">Emergency access</h3>
        <p className="mt-1 text-xs text-[var(--muted)]">Two admins are required: this screen can only open a request, and a different signed-in admin has to approve it from their own session. The grant expires on its own and is read-only. It never turns recording on.</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <label className="text-xs font-semibold">Workspace id<input value={newGrant.workspaceId} onChange={event => setNewGrant({ ...newGrant, workspaceId: event.target.value })} className="input-field mt-1 w-full" /></label>
          <label className="text-xs font-semibold">Ticket / incident<input value={newGrant.ticket} onChange={event => setNewGrant({ ...newGrant, ticket: event.target.value })} className="input-field mt-1 w-full" /></label>
          <label className="text-xs font-semibold">Reason<select value={newGrant.reason} onChange={event => setNewGrant({ ...newGrant, reason: event.target.value })} className="input-field mt-1 w-full">
            {['bug_investigation', 'data_integrity', 'security_incident', 'customer_request', 'legal_request', 'other'].map(reason => <option key={reason} value={reason}>{reason}</option>)}
          </select></label>
          <label className="text-xs font-semibold">Minutes<select value={newGrant.minutes} onChange={event => setNewGrant({ ...newGrant, minutes: Number(event.target.value) as 5 | 15 | 30 })} className="input-field mt-1 w-full">
            {[5, 15, 30].map(minutes => <option key={minutes} value={minutes}>{minutes}</option>)}
          </select></label>
          <label className="text-xs font-semibold sm:col-span-2">Justification (30+ characters)<textarea value={newGrant.justification} onChange={event => setNewGrant({ ...newGrant, justification: event.target.value })} rows={2} className="input-field mt-1 w-full" /></label>
        </div>
        <button type="button" onClick={() => void createGrant()} disabled={pending !== null} className="mt-2 inline-flex min-h-11 items-center gap-2 rounded bg-[var(--neg)] px-3 text-sm font-semibold text-[var(--on-neg)] disabled:opacity-60"><AlertTriangle aria-hidden="true" size={14} /> Open emergency access</button>

        {grants.length > 0 && <MiniTable caption="Emergency grants" rows={grants} rowKey={row => row.id} columns={[
          { header: 'State', cell: row => row.state === 'active' ? <span className="inline-flex items-center gap-1 text-[var(--pos)]"><CheckCircle2 aria-hidden="true" size={14} />active</span> : row.state === 'pending_approval' ? 'waiting for a second admin' : row.state },
          { header: 'Workspace', cell: row => row.workspaceId },
          { header: 'Reason', cell: row => row.reason },
          { header: 'Expires', cell: row => when(row.expiresAt) },
          { header: 'Next', cell: row => <div className="flex flex-wrap gap-1">
            {row.state === 'pending_approval' && <button type="button" onClick={() => void approve(row.id)} disabled={pending !== null} className="min-h-9 rounded border border-[var(--line)] px-2 text-xs disabled:opacity-60">Approve</button>}
            {(row.state === 'active' || row.state === 'pending_approval') ? <button type="button" onClick={() => void revoke(row.id)} disabled={pending !== null} className="min-h-9 rounded border border-[var(--line)] px-2 text-xs disabled:opacity-60">Revoke</button> : '—'}
          </div> },
        ]} />}
      </div>
    </div>}

    {section === 'trace' && <div className="space-y-4">
      <div className={card}>
        <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">Execution trace</h3>
        <p className="mt-1 text-xs text-[var(--muted)]">Metadata only, with masked org and user ids. Each open is written to the access log. Cleaned diagnostics text is never shown here: it needs a named emergency grant.</p>
        {!executions.length && <p className="mt-2 text-sm text-[var(--muted)]">No executions in this window.</p>}
        {executions.length > 0 && <MiniTable caption="Recent executions" rows={executions} rowKey={row => row.executionId} columns={[
          { header: 'When', cell: row => row.createdAt ? when(row.createdAt) : '—' },
          { header: 'Execution', cell: row => <bdi>{row.executionId}</bdi> },
          { header: 'Scope', cell: row => asText(row.scope) },
          { header: 'Route', cell: row => asText(row.route?.path) },
          { header: 'Latency', cell: row => numText(row.latency?.totalMs, ' ms') },
          { header: 'Cost (US¢)', cell: row => typeof row.cost?.cents === 'number' ? String(row.cost.cents) : 'n/a' },
          { header: 'Signals', cell: row => (row.signals ?? []).map(signal => asText(signal.code)).join(', ') || 'none' },
          { header: 'Next', cell: row => <button type="button" onClick={() => void openTrace(row.executionId)} disabled={pending !== null} className="min-h-9 rounded border border-[var(--line)] px-2 text-xs disabled:opacity-60">Open trace</button> },
        ]} />}
      </div>

      {trace && <div className={card} data-testid="execution-trace">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">Trace <bdi>{asText(traceExecution?.executionId)}</bdi></h3>
          <button type="button" onClick={() => setTrace(null)} className="min-h-9 rounded border border-[var(--line)] px-2 text-xs">Close trace</button>
        </div>
        {!traceExecution && <p className="mt-2 text-sm text-[var(--muted)]">This execution was not found.</p>}
        {traceExecution && <>
          <dl className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {[
              ['Created', traceExecution.createdAt ? when(traceExecution.createdAt) : '—'],
              ['Workspace (masked)', asText(traceExecution.workspaceId)],
              ['User (masked)', asText(traceExecution.uid)],
              ['Scope', asText(traceExecution.scope)],
              ['Route', asText(traceExecution.route?.path)],
              ['Model tier / reason', `${asText(traceExecution.route?.modelTier)} · ${asText(traceExecution.route?.modelReason)}`],
              ['Model requested → resolved', `${asText(traceExecution.models?.requested)} → ${asText(traceExecution.models?.resolved)}`],
              ['Latency', numText(traceExecution.latency?.totalMs, ' ms')],
              ['Cost (US cents)', typeof traceExecution.cost?.cents === 'number' ? String(traceExecution.cost.cents) : 'n/a'],
              ['Tokens in / out', `${numText(traceExecution.tokens?.input)} / ${numText(traceExecution.tokens?.output)}`],
              ['Retries', `${numText(traceExecution.retries?.count ?? 0)}${listText(traceExecution.retries?.reasons) !== '—' ? ` (${listText(traceExecution.retries?.reasons)})` : ''}`],
              ['Fallbacks', `${numText(traceExecution.fallbacks?.count ?? 0)}${listText(traceExecution.fallbacks?.reasons) !== '—' ? ` (${listText(traceExecution.fallbacks?.reasons)})` : ''}`],
              ['Verification', Object.entries(traceExecution.verification ?? {}).map(([key, value]) => `${key}: ${asText(value)}`).join(' · ') || '—'],
              ['Proposal', Object.entries(traceExecution.proposal ?? {}).map(([key, value]) => `${key}: ${asText(value)}`).join(' · ') || '—'],
              ['Diagnostics', traceExecution.diagnostics ? `${asText(traceExecution.diagnostics.level)} · ${asText(traceExecution.diagnostics.placeholders)} placeholders · expires ${traceExecution.diagnostics.expiresAt ? when(traceExecution.diagnostics.expiresAt) : '—'}` : 'none stored'],
            ].map(([label, value]) => <div key={label}><dt className="text-xs font-semibold text-[var(--muted)]">{label}</dt><dd className="break-words text-sm text-[var(--text)]">{value}</dd></div>)}
          </dl>

          <div className="mt-3">
            <h4 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">Tools</h4>
            {!traceTools.length && <p className="mt-1 text-sm text-[var(--muted)]">No tools called.</p>}
            {traceTools.length > 0 && <MiniTable caption="Tools called in this execution" rows={traceTools} rowKey={row => row.key} columns={[
              { header: 'Tool', cell: row => asText(row.name) },
              { header: 'Status', cell: row => asText(row.status) },
              { header: 'Duration', cell: row => numText(row.ms, ' ms'), align: 'right' },
              { header: 'Code', cell: row => asText(row.code) },
            ]} />}
          </div>

          <div className="mt-3">
            <h4 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">Quality signals</h4>
            {!traceSignals.length && <p className="mt-1 text-sm text-[var(--muted)]">No signals on this answer.</p>}
            {traceSignals.length > 0 && <MiniTable caption="Signals on this execution" rows={traceSignals} rowKey={row => row.key} columns={[
              { header: 'Signal', cell: row => asText(row.code) },
              { header: 'Severity', cell: row => asText(row.severity) },
              { header: 'Detected', cell: row => row.detectedAt ? when(row.detectedAt) : '—' },
            ]} />}
          </div>

          <div className="mt-3">
            <h4 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">Proposal outcomes</h4>
            {!traceProposals.length && <p className="mt-1 text-sm text-[var(--muted)]">No drafted proposals for this answer.</p>}
            {traceProposals.length > 0 && <MiniTable caption="Proposal outcomes" rows={traceProposals} rowKey={row => row.key} columns={[
              { header: 'Step', cell: row => <bdi>{asText(row.stepId)}</bdi> },
              { header: 'Command', cell: row => asText(row.command) },
              { header: 'Risk', cell: row => asText(row.risk) },
              { header: 'State', cell: row => asText(row.state) },
            ]} />}
          </div>
        </>}
      </div>}
    </div>}
  </section>;
}

import { localeOf } from '../../locales/config';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { runCommand } from '../../lib/runCommand';
import { RowTable } from '../ui/RowTable';
import { LoadingState } from '../ui/LoadingState';
import { useArea } from '../../locales/useArea';
import { floQuality } from '../../locales/areas/flo-quality';
import { useUiLanguage } from '../../lib/i18n/useUiLanguage';
import type { Language } from '../../locales/config';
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
  suggestion: string; executionIds: string[]; issueUrl?: string; regressionCaseId?: string;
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

/** A plain count over a denominator, in the same shape the rate rows use. */
const share = (numerator: number, denominator: number) =>
  denominator ? `${Math.round((numerator / denominator) * 10000) / 100}% (${numerator}/${denominator})` : 'n/a';

/** The routing shares as table rows: the overview carries one rate per bucket, not a list. */
const routingRows = (routing: RoutingShare) =>
  (['code', 'luna', 'terra', 'other'] as const).map(bucket => ({ bucket, count: routing[bucket].numerator, share: routing[bucket] }));

const pct = (rate: Rate | undefined) => rate?.percent === null || rate?.percent === undefined ? 'n/a' : `${rate.percent}% (${rate.numerator}/${rate.denominator})`;
const when = (iso: string, language: Language) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(localeOf(language));
};

const card = 'rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3';

/** The shared declarative table, so this screen never hand-writes a table of its own. */
function MiniTable<T>({ caption, rows, rowKey, columns }: {
  caption: string;
  rows: readonly T[];
  rowKey: (row: T) => string;
  columns: ReadonlyArray<{ header: string; cell: (row: T) => React.ReactNode; align?: 'left' | 'right' }>;
}) {
  return <div className="overflow-x-auto" role="region" aria-label={caption} tabIndex={0}>{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}<RowTable caption={caption} rows={rows} rowKey={rowKey} tableClassName="mt-2 w-full"
    columns={columns.map(column => ({ header: column.header, cell: (row: T) => column.cell(row), ...(column.align ? { align: column.align } : {}) }))} /></div>;
}

const STATUS_KEYS = {
  open: 'Open', investigating: 'Investigating', test_created: 'Test created', issue_assigned: 'Issue assigned', resolved: 'Resolved',
} as const;
const SEVERITY_KEYS = { high: 'High', medium: 'Medium', low: 'Low' } as const;
const REASON_KEYS = {
  bug_investigation: 'Bug investigation', data_integrity: 'Data integrity', security_incident: 'Security incident',
  customer_request: 'Customer request', legal_request: 'Legal request', other: 'Other',
} as const;

export function FloQualityPanel() {
  const t = useArea(floQuality);
  const language = useUiLanguage();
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
  const [testFor, setTestFor] = useState<Opportunity | null>(null);
  const [testForm, setTestForm] = useState({ question: '', values: '', must: '', mustNot: '' });
  const [createdTest, setCreatedTest] = useState<{ opportunityId: string; caseId: string; yaml: string } | null>(null);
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

  /** Defensive display helpers: a trace payload is read field by field and never spread. */
  const asText = (value: unknown, fallback = '—'): string =>
    typeof value === 'string' && value.trim() ? value : typeof value === 'boolean' ? (value ? t('yes') : t('no')) : typeof value === 'number' && Number.isFinite(value) ? String(value) : fallback;
  const numText = (value: unknown, unit = ''): string => typeof value === 'number' && Number.isFinite(value) ? `${value}${unit}` : '—';
  const listText = (value: unknown): string => Array.isArray(value) && value.length ? value.map(item => asText(item)).join(', ') : '—';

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
      if (current()) setError(err instanceof Error ? err.message : floQuality.t('The quality data could not be loaded.'));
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
      setNotice(t('The opportunity was updated.'));
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : t('The decision could not be saved.')); return false; }
  });

  const openCreateTest = (row: Opportunity) => {
    setNotice('');
    setError('');
    setCreatedTest(null);
    setTestFor(row);
    setTestForm({ question: '', values: '', must: '', mustNot: '' });
  };

  const createTest = (): Promise<boolean> => {
    const row = testFor;
    if (!row) return Promise.resolve(false);
    return runExclusive(`test:${row.id}`, async () => {
      setNotice('');
      setError('');
      try {
        const list = (value: string) => value.split('\n').map(line => line.trim()).filter(Boolean);
        const values = list(testForm.values);
        const must = list(testForm.must);
        const mustNot = list(testForm.mustNot);
        const data = await runCommand<{ case: { id: string }; yaml: string }>({
          path: `/api/v1/admin/flo/opportunities/${encodeURIComponent(row.id)}/regression`,
          method: 'POST',
          body: {
            question: testForm.question.trim(),
            ...(values.length ? { values } : {}),
            ...(must.length ? { must } : {}),
            ...(mustNot.length ? { mustNot } : {}),
          },
        });
        setCreatedTest({ opportunityId: row.id, caseId: data.case.id, yaml: data.yaml });
        setOpportunities(previous => previous.map(opportunity => opportunity.id === row.id
          ? { ...opportunity, status: 'test_created', regressionCaseId: data.case.id } : opportunity));
        setTestFor(null);
        setNotice(t('Test case created: {id}', { id: data.case.id }));
        return true;
      } catch (err) { setError(err instanceof Error ? err.message : t('The test case could not be created.')); return false; }
    });
  };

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
    } catch (err) { setError(err instanceof Error ? err.message : t('This case’s content could not be opened.')); return false; }
    return true;
    });
  };

  const createGrant = (): Promise<boolean> => runExclusive('grant', async () => {
    setError('');
    try {
      await runCommand({ path: '/api/v1/admin/flo/emergency', method: 'POST', body: newGrant });
      setNewGrant({ workspaceId: '', ticket: '', reason: 'bug_investigation', justification: '', minutes: 15 });
      setNotice(t('Emergency access requested. A second admin has to approve it before anything can be read.'));
      await load();
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : t('The grant could not be opened.')); return false; }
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
      setNotice(t('The grant is approved and starts its minutes now.'));
      await load();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : t('The grant could not be approved.'));
      return false;
    }
  });

  const revoke = (id: string) => runExclusive(`revoke:${id}`, async () => {
    try {
      await runCommand({ path: `/api/v1/admin/flo/emergency/${encodeURIComponent(id)}/revoke`, method: 'POST', body: { reason: 'revoked from the admin panel' } });
      await load();
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : t('The grant could not be revoked.')); return false; }
  });

  const openTrace = (executionId: string) => runExclusive(`trace:${executionId}`, async () => {
    setNotice('');
    setError('');
    setTrace(null);
    try {
      const data = await runCommand<TraceDetail>({ path: `/api/v1/admin/flo/executions/${encodeURIComponent(executionId)}` });
      setTrace(data ?? {});
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : t('The execution trace could not be loaded.')); return false; }
  });

  const traceExecution = trace?.execution;
  const traceTools = (traceExecution?.tools ?? []).map((tool, index) => ({ ...tool, key: `${index}:${tool.name ?? ''}` }));
  const traceProposals = (trace?.proposals ?? []).map((row, index) => ({
    key: `${index}:${asText(row.stepId)}`, stepId: row.stepId, command: row.command, risk: row.risk, state: row.state,
  }));
  const traceSignals = (traceExecution?.signals ?? []).map((signal, index) => ({ ...signal, key: `${index}:${signal.code ?? ''}` }));

  const statusLabel = (status: string) => status in STATUS_KEYS ? t(STATUS_KEYS[status as keyof typeof STATUS_KEYS]) : status;
  const severityLabel = (severity: string) => severity in SEVERITY_KEYS ? t(SEVERITY_KEYS[severity as keyof typeof SEVERITY_KEYS]) : severity;
  const reasonLabel = (reason: string) => reason in REASON_KEYS ? t(REASON_KEYS[reason as keyof typeof REASON_KEYS]) : reason;

  const tab = (id: typeof section, label: string) => <button key={id} type="button" onClick={() => setSection(id)}
    aria-pressed={section === id}
    className={`option-state min-h-11 rounded-lg px-3 text-xs font-black uppercase tracking-widest ${section === id ? 'bg-[var(--brass)] text-[var(--ink)]' : 'border border-[var(--line)] text-[var(--muted)] hover:bg-[var(--elevated)]'}`}>
    {label}
  </button>;

  const truncationKey = truncated?.executions && truncated?.feedback
    ? 'This window holds more records than the page totals: the figures below cover the most recent sample of answers and ratings, and more remain. Choose a shorter window for exact totals.'
    : truncated?.executions
      ? 'This window holds more records than the page totals: the figures below cover the most recent sample of answers, and more remain. Choose a shorter window for exact totals.'
      : 'This window holds more records than the page totals: the figures below cover the most recent sample of ratings, and more remain. Choose a shorter window for exact totals.';
  const amountCheck = overview?.verification.checks.find(check => check.check === 'amount');

  return <section className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 className="text-2xl font-black tracking-tight">{t('Flo quality')}</h2>
        <p className="text-sm text-[var(--muted)]">{t('Metadata only. A case’s shared content and emergency access are separate, named requests — every view is logged.')}</p>
      </div>
      <div className="flex items-center gap-2">
        <label className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">{t('Days')}
          <select value={days} onChange={event => setDays(Number(event.target.value))} className="input-field ms-2 min-h-11">
            {[1, 7, 14, 30, 90].map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-3 text-sm">
          <RefreshCw aria-hidden="true" size={16} className={loading ? 'animate-spin' : ''} /> {t('Refresh')}
        </button>
      </div>
    </div>

    <div className="flex flex-wrap gap-2">{[['quality', t('Quality & accounting')], ['queue', t('Opportunities')], ['feedback', t('Feedback queue')], ['access', t('Access & emergency')], ['trace', t('Execution trace')]].map(([id, label]) => tab(id as typeof section, label))}</div>
    {notice && <p className="rounded-lg border border-[var(--pos)]/40 bg-[var(--pos)]/10 p-2 text-sm text-[var(--text)]">{notice}</p>}
    {error && <p role="alert" className="rounded-lg border border-[var(--neg)]/40 bg-[var(--neg)]/10 p-2 text-sm text-[var(--text)]">{error}</p>}

    {section === 'quality' && <div className="space-y-4">
      {!overview && (loading ? <LoadingState label={t('Loading…')} rows={3} /> : <p className={card}>{t('No data for this window.')}</p>)}
      {overview && <>
        {(truncated?.executions || truncated?.feedback) && <p role="status" className="rounded-lg border border-[var(--warn-line)] bg-[var(--warn-soft)] p-2 text-sm text-[var(--text)]">
          {t(truncationKey)}
        </p>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            [t('Questions'), String(overview.questions)],
            [t('Completion'), pct(overview.completion)],
            [t('Positive feedback'), pct(overview.positiveFeedback)],
            [t('Reports'), share(overview.reports, overview.questions)],
            [t('Fallback'), pct(overview.fallback)],
            [t('Average / p95'), `${overview.latencyMs.average} / ${overview.latencyMs.p95} ms`],
            [t('Cost per question (US cents)'), overview.cost.averageCents === null ? 'n/a' : String(overview.cost.averageCents)],
            [t('Warnings'), t('{high} high · {total} in all · {executions} answers', { high: overview.warnings.high, total: overview.warnings.total, executions: overview.warnings.executions })],
          ].map(([label, value]) => <div key={label} className={card}>
            <p className="text-xs font-bold uppercase tracking-widest text-[var(--muted)]">{label}</p>
            <p className="mt-1 text-lg font-bold text-[var(--text)]">{value}</p>
          </div>)}
        </div>

        <div className={card}>
          <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">{t('Routing')}</h3>
          <MiniTable caption={t('Routing by bucket')} rows={routingRows(overview.routing)} rowKey={row => row.bucket} columns={[
            { header: t('Bucket'), cell: row => row.bucket },
            { header: t('Count'), cell: row => row.count, align: 'right' },
            { header: t('Share'), cell: row => pct(row.share), align: 'right' },
          ]} />
        </div>

        <div className={card}>
          <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">{t('Verification by check (never one score)')}</h3>
          <p className="mt-1 text-sm text-[var(--text)]">{amountCheck && amountCheck.total
            ? t('Amount check: {pass} PASS of {total} ({fail} FAIL, {unknown} not checked).', { pass: amountCheck.pass, total: amountCheck.total, fail: amountCheck.fail, unknown: amountCheck.unknown })
            : t('No amount check ran in this window.')}</p>
          <MiniTable caption={t('Verification by check')} rows={overview.verification.checks} rowKey={row => row.check} columns={[
            { header: t('Check'), cell: row => row.check },
            { header: t('Pass'), cell: row => row.pass, align: 'right' },
            { header: t('Fail'), cell: row => row.fail, align: 'right' },
            { header: t('Unknown'), cell: row => row.unknown, align: 'right' },
            { header: t('Failure rate'), cell: row => row.failureRate === null ? 'n/a' : `${row.failureRate}%`, align: 'right' },
          ]} />
        </div>

        {accounting && <div className={card}>
          <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">{t('Accounting quality')}</h3>
          <dl className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {[
              [t('Amount verification failure'), pct(accounting.amountVerificationFailure)],
              [t('Period match'), pct(accounting.periodMatch)],
              [t('Basis match'), pct(accounting.basisMatch)],
              [t('Currency mismatch'), pct(accounting.currencyMismatch)],
              [t('Entity correction'), pct(accounting.entityCorrection)],
              [t('Draft acceptance (unchanged)'), pct(accounting.draftAcceptance)],
              [t('Draft correction'), pct(accounting.draftCorrection)],
              [t('Paid-document attempts'), String(accounting.paidDocumentAttempts)],
              [t('Locked-period attempts'), String(accounting.lockedPeriodAttempts)],
              [t('Unnecessary clarification'), pct(accounting.unnecessaryClarification)],
              [t('Answers without AI'), pct(accounting.codeWithoutAi)],
            ].map(([label, value]) => <div key={label}><dt className="text-xs font-semibold text-[var(--muted)]">{label}</dt><dd className="text-sm text-[var(--text)]">{value}</dd></div>)}
          </dl>
        </div>}

        <div className={card}>
          <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">{t('Prompt × model (sample size stated per row)')}</h3>
          <MiniTable caption={t('Prompt and model comparison')} rows={promptModel} rowKey={row => `${row.promptVersion}:${row.model}:${row.tier}`} columns={[
            { header: t('Prompt'), cell: row => row.promptVersion },
            { header: t('Model'), cell: row => <>{row.model} <span className="text-[var(--muted)]">({row.tier})</span></> },
            { header: t('Sample'), cell: row => row.sampleSize, align: 'right' },
            { header: t('Completion'), cell: row => pct(row.completion), align: 'right' },
            { header: t('Amount failure'), cell: row => pct(row.amountFailure), align: 'right' },
            { header: t('Thumbs down'), cell: row => row.negativeFeedback, align: 'right' },
            { header: t('Avg ms'), cell: row => Math.round(row.averageLatencyMs), align: 'right' },
            { header: t('Avg US¢'), cell: row => row.averageCostCents === null ? 'n/a' : row.averageCostCents, align: 'right' },
          ]} />
        </div>
      </>}
    </div>}

    {section === 'queue' && <div className={card}>
      <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">{t('Improvement opportunities')}</h3>
      {!opportunities.length && <p className="mt-2 text-sm text-[var(--muted)]">{t('No signals in this window.')}</p>}
      {opportunities.length > 0 && <MiniTable caption={t('Improvement opportunities')} rows={opportunities} rowKey={row => row.id} columns={[
        { header: t('Signal'), cell: row => <span className="font-semibold">{row.code}</span> },
        { header: t('Severity'), cell: row => <span className={row.severity === 'high' ? 'text-[var(--neg)]' : row.severity === 'medium' ? 'text-[var(--warn)]' : 'text-[var(--muted)]'}>{severityLabel(row.severity)}</span> },
        { header: t('Count'), cell: row => row.count, align: 'right' },
        { header: t('Last seen'), cell: row => when(row.lastSeen, language) },
        { header: t('Status'), cell: row => statusLabel(row.status) },
        { header: t('Next'), cell: row => <div className="flex flex-wrap gap-1">
          {row.status === 'open' && <button type="button" onClick={() => void decide(row.id, 'investigating')} disabled={pending !== null} className="min-h-11 rounded border border-[var(--line)] px-2 text-xs disabled:opacity-60">{t('Investigate')}</button>}
          <button type="button" onClick={() => openCreateTest(row)} disabled={pending !== null} className="min-h-11 rounded border border-[var(--line)] px-2 text-xs disabled:opacity-60">{t('Create test')}</button>
          {row.status !== 'resolved' && <button type="button" onClick={() => void decide(row.id, 'resolved')} disabled={pending !== null} className="min-h-11 rounded border border-[var(--line)] px-2 text-xs disabled:opacity-60">{t('Resolved')}</button>}
          <a className="min-h-11 rounded border border-[var(--line)] px-2 text-xs leading-9" href={`https://github.com/shmuelbiller1/ledgerflow/issues?q=${encodeURIComponent(row.code)}`} target="_blank" rel="noopener noreferrer">{t('Find issue')}</a>
        </div> },
      ]} />}
      {createdTest && <div data-testid="created-test" className="mt-3 rounded-lg border border-[var(--line)] bg-[var(--elevated)] p-3 text-sm">
        <p className="font-semibold">{t('Test case created: {id}', { id: createdTest.caseId })}</p>
        <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-[var(--surface)] p-2 text-xs">{createdTest.yaml}</pre>
      </div>}
      {testFor && <form data-testid="create-test-form" className="mt-3 space-y-2 rounded-lg border border-[var(--line)] p-3" onSubmit={event => { event.preventDefault(); void createTest(); }}>
        <h4 className="text-sm font-semibold">{t('Create a regression test for {signal}', { signal: testFor.code })}</h4>
        <label className="block text-xs font-semibold">{t('Question')}
          <textarea value={testForm.question} onChange={event => setTestForm({ ...testForm, question: event.target.value })} rows={2} className="input-field mt-1 min-h-11 w-full" />
        </label>
        <label className="block text-xs font-semibold">{t('Expected values (one per line)')}
          <textarea value={testForm.values} onChange={event => setTestForm({ ...testForm, values: event.target.value })} rows={2} className="input-field mt-1 min-h-11 w-full" />
        </label>
        <label className="block text-xs font-semibold">{t('Must (one per line)')}
          <textarea value={testForm.must} onChange={event => setTestForm({ ...testForm, must: event.target.value })} rows={2} className="input-field mt-1 min-h-11 w-full" />
        </label>
        <label className="block text-xs font-semibold">{t('Must not (one per line)')}
          <textarea value={testForm.mustNot} onChange={event => setTestForm({ ...testForm, mustNot: event.target.value })} rows={2} className="input-field mt-1 min-h-11 w-full" />
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={pending !== null || testForm.question.trim().length < 5} className="min-h-11 rounded-lg bg-[var(--brass)] px-4 text-sm font-semibold text-[var(--on-brass)] disabled:opacity-60">{pending ? t('Creating…') : t('Create test')}</button>
          <button type="button" onClick={() => setTestFor(null)} disabled={pending !== null} className="min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold disabled:opacity-60">{t('Cancel')}</button>
        </div>
      </form>}
    </div>}

    {section === 'feedback' && <div className={card}>
      <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">{t('Feedback queue')}</h3>
      {!feedback.length && <p className="mt-2 text-sm text-[var(--muted)]">{t('No feedback in this window.')}</p>}
      {feedback.length > 0 && <MiniTable caption={t('Feedback queue')} rows={feedback} rowKey={row => row.feedbackId} columns={[
        { header: t('When'), cell: row => when(row.createdAt, language) },
        { header: t('Rating'), cell: row => row.rating === 'up' ? '👍' : '👎' },
        { header: t('Categories'), cell: row => (row.categories ?? []).join(', ') || '—' },
        { header: t('Case'), cell: row => row.ticketId ?? '—' },
        { header: t('Sharing'), cell: row => <>{row.hasSharedContent ? t('shared content') : t('rating only')}{row.sharingReason ? ` · ${row.sharingReason}` : ''}</> },
        { header: t('Next'), cell: row => row.hasSharedContent ? <button type="button" onClick={() => setOpenCase({ feedbackId: row.feedbackId, executionId: row.executionId, purpose: '' })}
          className="min-h-11 rounded border border-[var(--line)] px-2 text-xs">{t('Open shared content')}</button> : '—' },
      ]} />}
      {openCase && <div className="mt-3 rounded-lg border border-[var(--warn-line)] bg-[var(--warn-soft)] p-3 text-sm text-[var(--text)]">
        <p className="font-semibold">{t('Opening this case’s content is logged with your name and this purpose.')}</p>
        <label className="mt-2 block text-xs font-semibold">{t('Why are you opening it? (ticket or reason)')}
          <input value={openCase.purpose} onChange={event => setOpenCase({ ...openCase, purpose: event.target.value })} className="input-field mt-1 min-h-11 w-full" />
        </label>
        <div className="mt-2 flex gap-2">
          <button type="button" onClick={() => void viewShared()} disabled={openCase.purpose.trim().length < 3} className="min-h-11 rounded bg-[var(--brass)] px-3 text-sm font-semibold text-[var(--on-brass)] hover:bg-[var(--brass-hover)] disabled:opacity-60"><ShieldAlert aria-hidden="true" className="inline" size={14} /> {t('Open (logged)')}</button>
          <button type="button" onClick={() => setOpenCase(null)} className="min-h-11 rounded px-3 text-sm">{t('Close')}</button>
        </div>
        {openCase.shared && <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-[var(--surface)] p-2 text-xs text-[var(--text)]">{JSON.stringify(openCase.shared, null, 2)}</pre>}
      </div>}
    </div>}

    {section === 'access' && <div className="space-y-4">
      <div className={card}>
        <h3 className="inline-flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-[var(--muted)]">
          {access?.chain.valid ? <ShieldCheck aria-hidden="true" size={16} className="text-[var(--pos)]" /> : <ShieldAlert aria-hidden="true" size={16} className="text-[var(--neg)]" />}
          {t('Access history chain')}
        </h3>
        <p className="mt-1 text-sm">{access?.chain.valid ? t('The hash chain is intact.') : t('Chain broken at {id}.', { id: access?.chain.brokenAtId ?? t('an unknown entry') })}</p>
        <MiniTable caption={t('Access history')} rows={(access?.entries ?? []).slice(0, 100)} rowKey={row => row.id} columns={[
          { header: t('When'), cell: row => when(row.at, language) },
          { header: t('Who'), cell: row => row.actorUid },
          { header: t('Mode'), cell: row => row.mode },
          { header: t('Action'), cell: row => <>{row.action}{row.outcome ? ` (${row.outcome})` : ''}</> },
          { header: t('Workspace'), cell: row => row.workspaceId },
          { header: t('What was opened'), cell: row => row.resource || '—' },
          { header: t('Purpose'), cell: row => row.purpose },
        ]} />
      </div>

      <div className={card}>
        <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">{t('Emergency access')}</h3>
        <p className="mt-1 text-xs text-[var(--muted)]">{t('Two admins are required: this screen can only open a request, and a different signed-in admin has to approve it from their own session. The grant expires on its own and is read-only. It never turns recording on.')}</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <label className="text-xs font-semibold">{t('Workspace id')}<input value={newGrant.workspaceId} onChange={event => setNewGrant({ ...newGrant, workspaceId: event.target.value })} className="input-field mt-1 min-h-11 w-full" /></label>
          <label className="text-xs font-semibold">{t('Ticket / incident')}<input value={newGrant.ticket} onChange={event => setNewGrant({ ...newGrant, ticket: event.target.value })} className="input-field mt-1 min-h-11 w-full" /></label>
          <label className="text-xs font-semibold">{t('Reason')}<select value={newGrant.reason} onChange={event => setNewGrant({ ...newGrant, reason: event.target.value })} className="input-field mt-1 min-h-11 w-full">
            {['bug_investigation', 'data_integrity', 'security_incident', 'customer_request', 'legal_request', 'other'].map(reason => <option key={reason} value={reason}>{reasonLabel(reason)}</option>)}
          </select></label>
          <label className="text-xs font-semibold">{t('Minutes')}<select value={newGrant.minutes} onChange={event => setNewGrant({ ...newGrant, minutes: Number(event.target.value) as 5 | 15 | 30 })} className="input-field mt-1 min-h-11 w-full">
            {[5, 15, 30].map(minutes => <option key={minutes} value={minutes}>{minutes}</option>)}
          </select></label>
          <label className="text-xs font-semibold sm:col-span-2">{t('Justification (30+ characters)')}<textarea value={newGrant.justification} onChange={event => setNewGrant({ ...newGrant, justification: event.target.value })} rows={2} className="input-field mt-1 min-h-11 w-full" /></label>
        </div>
        <button type="button" onClick={() => void createGrant()} disabled={pending !== null} className="mt-2 inline-flex min-h-11 items-center gap-2 rounded bg-[var(--neg)] px-3 text-sm font-semibold text-[var(--on-neg)] disabled:opacity-60"><AlertTriangle aria-hidden="true" size={14} /> {t('Open emergency access')}</button>

        {grants.length > 0 && <MiniTable caption={t('Emergency grants')} rows={grants} rowKey={row => row.id} columns={[
          { header: t('State'), cell: row => row.state === 'active' ? <span className="inline-flex items-center gap-1 text-[var(--pos)]"><CheckCircle2 aria-hidden="true" size={14} />{t('active')}</span> : row.state === 'pending_approval' ? t('waiting for a second admin') : row.state },
          { header: t('Workspace'), cell: row => row.workspaceId },
          { header: t('Reason'), cell: row => reasonLabel(row.reason) },
          { header: t('Expires'), cell: row => when(row.expiresAt, language) },
          { header: t('Next'), cell: row => <div className="flex flex-wrap gap-1">
            {row.state === 'pending_approval' && <button type="button" onClick={() => void approve(row.id)} disabled={pending !== null} className="min-h-11 rounded border border-[var(--line)] px-2 text-xs disabled:opacity-60">{t('Approve')}</button>}
            {(row.state === 'active' || row.state === 'pending_approval') ? <button type="button" onClick={() => void revoke(row.id)} disabled={pending !== null} className="min-h-11 rounded border border-[var(--line)] px-2 text-xs disabled:opacity-60">{t('Revoke')}</button> : '—'}
          </div> },
        ]} />}
      </div>
    </div>}

    {section === 'trace' && <div className="space-y-4">
      <div className={card}>
        <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">{t('Execution trace')}</h3>
        <p className="mt-1 text-xs text-[var(--muted)]">{t('Metadata only, with masked org and user ids. Each open is written to the access log. Cleaned diagnostics text is never shown here: it needs a named emergency grant.')}</p>
        {!executions.length && <p className="mt-2 text-sm text-[var(--muted)]">{t('No executions in this window.')}</p>}
        {executions.length > 0 && <MiniTable caption={t('Recent executions')} rows={executions} rowKey={row => row.executionId} columns={[
          { header: t('When'), cell: row => row.createdAt ? when(row.createdAt, language) : '—' },
          { header: t('Execution'), cell: row => <bdi>{row.executionId}</bdi> },
          { header: t('Scope'), cell: row => asText(row.scope) },
          { header: t('Route'), cell: row => asText(row.route?.path) },
          { header: t('Latency'), cell: row => numText(row.latency?.totalMs, ' ms') },
          { header: t('Cost (US¢)'), cell: row => typeof row.cost?.cents === 'number' ? String(row.cost.cents) : 'n/a' },
          { header: t('Signals'), cell: row => (row.signals ?? []).map(signal => asText(signal.code)).join(', ') || t('none') },
          { header: t('Next'), cell: row => <button type="button" onClick={() => void openTrace(row.executionId)} disabled={pending !== null} className="btn-tonal">{t('Open trace')}</button> },
        ]} />}
      </div>

      {trace && <div className={card} data-testid="execution-trace">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">{t('Trace')} <bdi>{asText(traceExecution?.executionId)}</bdi></h3>
          <button type="button" onClick={() => setTrace(null)} className="btn-quiet">{t('Close trace')}</button>
        </div>
        {!traceExecution && <p className="mt-2 text-sm text-[var(--muted)]">{t('This execution was not found.')}</p>}
        {traceExecution && <>
          <dl className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {[
              [t('Created'), traceExecution.createdAt ? when(traceExecution.createdAt, language) : '—'],
              [t('Workspace (masked)'), asText(traceExecution.workspaceId)],
              [t('User (masked)'), asText(traceExecution.uid)],
              [t('Scope'), asText(traceExecution.scope)],
              [t('Route'), asText(traceExecution.route?.path)],
              [t('Model tier / reason'), `${asText(traceExecution.route?.modelTier)} · ${asText(traceExecution.route?.modelReason)}`],
              [t('Model requested → resolved'), `${asText(traceExecution.models?.requested)} → ${asText(traceExecution.models?.resolved)}`],
              [t('Latency'), numText(traceExecution.latency?.totalMs, ' ms')],
              [t('Cost (US cents)'), typeof traceExecution.cost?.cents === 'number' ? String(traceExecution.cost.cents) : 'n/a'],
              [t('Tokens in / out'), `${numText(traceExecution.tokens?.input)} / ${numText(traceExecution.tokens?.output)}`],
              [t('Retries'), `${numText(traceExecution.retries?.count ?? 0)}${listText(traceExecution.retries?.reasons) !== '—' ? ` (${listText(traceExecution.retries?.reasons)})` : ''}`],
              [t('Fallbacks'), `${numText(traceExecution.fallbacks?.count ?? 0)}${listText(traceExecution.fallbacks?.reasons) !== '—' ? ` (${listText(traceExecution.fallbacks?.reasons)})` : ''}`],
              [t('Verification'), Object.entries(traceExecution.verification ?? {}).map(([key, value]) => `${key}: ${asText(value)}`).join(' · ') || '—'],
              [t('Proposal'), Object.entries(traceExecution.proposal ?? {}).map(([key, value]) => `${key}: ${asText(value)}`).join(' · ') || '—'],
              [t('Diagnostics'), traceExecution.diagnostics ? `${asText(traceExecution.diagnostics.level)} · ${asText(traceExecution.diagnostics.placeholders)} ${t('placeholders')} · ${t('expires')} ${traceExecution.diagnostics.expiresAt ? when(traceExecution.diagnostics.expiresAt, language) : '—'}` : t('none stored')],
            ].map(([label, value]) => <div key={label}><dt className="text-xs font-semibold text-[var(--muted)]">{label}</dt><dd className="break-words text-sm text-[var(--text)]">{value}</dd></div>)}
          </dl>

          <div className="mt-3">
            <h4 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">{t('Tools')}</h4>
            {!traceTools.length && <p className="mt-1 text-sm text-[var(--muted)]">{t('No tools called.')}</p>}
            {traceTools.length > 0 && <MiniTable caption={t('Tools called in this execution')} rows={traceTools} rowKey={row => row.key} columns={[
              { header: t('Tool'), cell: row => asText(row.name) },
              { header: t('Status'), cell: row => asText(row.status) },
              { header: t('Duration'), cell: row => numText(row.ms, ' ms'), align: 'right' },
              { header: t('Code'), cell: row => asText(row.code) },
            ]} />}
          </div>

          <div className="mt-3">
            <h4 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">{t('Quality signals')}</h4>
            {!traceSignals.length && <p className="mt-1 text-sm text-[var(--muted)]">{t('No signals on this answer.')}</p>}
            {traceSignals.length > 0 && <MiniTable caption={t('Signals on this execution')} rows={traceSignals} rowKey={row => row.key} columns={[
              { header: t('Signal'), cell: row => asText(row.code) },
              { header: t('Severity'), cell: row => asText(row.severity) },
              { header: t('Detected'), cell: row => row.detectedAt ? when(row.detectedAt, language) : '—' },
            ]} />}
          </div>

          <div className="mt-3">
            <h4 className="text-sm font-bold uppercase tracking-wide text-[var(--muted)]">{t('Proposal outcomes')}</h4>
            {!traceProposals.length && <p className="mt-1 text-sm text-[var(--muted)]">{t('No drafted proposals for this answer.')}</p>}
            {traceProposals.length > 0 && <MiniTable caption={t('Proposal outcomes')} rows={traceProposals} rowKey={row => row.key} columns={[
              { header: t('Step'), cell: row => <bdi>{asText(row.stepId)}</bdi> },
              { header: t('Command'), cell: row => asText(row.command) },
              { header: t('Risk'), cell: row => asText(row.risk) },
              { header: t('State'), cell: row => asText(row.state) },
            ]} />}
          </div>
        </>}
      </div>}
    </div>}
  </section>;

}

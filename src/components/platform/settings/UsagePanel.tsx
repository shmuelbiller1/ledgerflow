import { planSourceText } from '../../../lib/planSourceText';
import { planFor } from '../../../lib/plans';
import React, { useEffect, useState } from 'react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { formatCurrency, formatDate } from '../../../lib/utils';

import { BRAND_NAME } from '../../../config/brand';
import { runCommand } from '../../../lib/runCommand';
import { percentWidthStyle } from '../../../lib/percentBar';
import { DEFAULT_AI_MARKUP } from '../../../lib/aiCredits';
import RecentAssistantTurns from './RecentAssistantTurns';
import { settingsAccessWords } from '../../../locales/areas/settings-access';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';
import { screenLocale } from '../../../lib/monthTitle';

interface Meter {
  used: number;
  limit: number;
}

type UsageMeterRow = {
  label: string;
  used: number;
  limit: number;
  formatValue?: (n: number) => string;
  refusal?: string;
  /** said instead of a refusal where passing the figure stops nothing */
  warning?: string;
  assistant?: boolean;
};

interface Usage {
  plan: string;
  planSource?: string;
  grantExpiresAt?: string | null;
  tester?: boolean;
  hasSubscription?: boolean;
  paymentStatus?: string | null;
  unlimited: boolean;
  entries?: { used: number; limit: number | null };
  entities?: Meter;
  firmClients?: Meter;
  paymentVolumeCents?: { used: number; limit: number | null; currency?: string; uncounted?: number; platformFeeBps?: number };
  seats: Meter;
  storageMb: Meter;
  /** SBX-2 Part 7: this month's assistant answers that used an AI model, and their cost. */
  assistant?: { month: string; turns: number; modelTurns: number; costCents: number; providerCostCents?: number; unpricedTurns?: number; limits: { modelTurns: number | null; costCents: number } | null;
    credits?: { included: number; granted: number; used: number; left: number; resetsOn: string; unlimited: boolean; markup?: number } };
  /** D14: outside apps today, apart from the assistant's own cost */
  connectedApps?: { apps: number; requests: number; proposals: number };
}

/** Near a limit from 80% on, so it is seen before anything is refused. */
export const NEAR_LIMIT = 0.8;

function MeterRows({ rows }: { rows: UsageMeterRow[] }) {
  const t = useArea(settingsAccessWords);
  return <ul className="space-y-2 text-sm">
    {rows.map(({ label, used, limit, formatValue, refusal, warning }) => {
      const share = limit > 0 ? used / limit : 0;
      const fmt = formatValue || ((n: number) => n.toLocaleString(screenLocale()));
      return <li key={label}>
        <div className="flex justify-between gap-2">
          <span>{label}</span>
          <span className="font-mono">{t('usagePanel.of', { amount: fmt(used), amount2: fmt(limit) })}</span>
        </div>
        <div className="mt-1 h-1.5 rounded bg-[var(--line)]" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used}>
          <div className={`h-1.5 rounded ${share >= 1 && !warning ? 'bg-[var(--neg)]' : share >= NEAR_LIMIT ? 'bg-[var(--warn)]' : 'bg-[var(--pos)]'}`} style={percentWidthStyle(Math.round(share * 100))} />
        </div>
        {warning ? share > 1 && <p role="status" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{warning}</p>
          : share >= 1 ? <p role={refusal ? 'alert' : 'status'} className="text-xs text-[var(--neg)]">{refusal ?? t('usagePanel.aboveDisplayedReferenceValue')}</p>
          : share >= NEAR_LIMIT ? <p className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{refusal ? t('usagePanel.nearLimit') : t('usagePanel.nearDisplayedReferenceValue')}</p> : null}
      </li>;
    })}
  </ul>;
}

function isUsage(value: unknown): value is Usage {
  if (!value || typeof value !== 'object') return false;
  const u = value as Record<string, unknown>;
  const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  const meter = (v: unknown) => !!v && typeof v === 'object' && number((v as Meter).used) && number((v as Meter).limit);
  if (typeof u.plan !== 'string' || typeof u.unlimited !== 'boolean' || !meter(u.seats) || !meter(u.storageMb)) return false;
  if (u.planSource !== undefined && typeof u.planSource !== 'string') return false;
  if (u.grantExpiresAt !== undefined && !(u.grantExpiresAt === null || typeof u.grantExpiresAt === 'string')) return false;
  if (u.tester !== undefined && typeof u.tester !== 'boolean') return false;
  if (u.hasSubscription !== undefined && typeof u.hasSubscription !== 'boolean') return false;
  if (u.paymentStatus !== undefined && !(u.paymentStatus === null || typeof u.paymentStatus === 'string')) return false;
  if (['entities', 'firmClients'].some(k => u[k] !== undefined && !meter(u[k]))) return false;
  if (u.paymentVolumeCents !== undefined) {
    const volume = u.paymentVolumeCents as { used?: unknown; limit?: unknown } | null;
    if (!volume || !number(volume.used) || !(volume.limit === null || number(volume.limit))) return false;
  }
  if (u.entries !== undefined) {
    if (!u.entries || typeof u.entries !== 'object') return false;
    const entries = u.entries as { used?: unknown; limit?: unknown };
    if (!number(entries.used) || !(entries.limit === null || number(entries.limit))) return false;
  }
  if (u.assistant !== undefined) {
    if (!u.assistant || typeof u.assistant !== 'object') return false;
    const a = u.assistant as { modelTurns?: unknown; costCents?: unknown; providerCostCents?: unknown; unpricedTurns?: unknown; limits?: { modelTurns?: unknown; costCents?: unknown } | null };
    if (a.providerCostCents !== undefined && !(number(a.providerCostCents) && (a.providerCostCents as number) >= 0)) return false;
    if (a.unpricedTurns !== undefined && !(Number.isSafeInteger(a.unpricedTurns) && (a.unpricedTurns as number) >= 0)) return false;
    if (!number(a.modelTurns) || !number(a.costCents) || !(a.limits === null || (!!a.limits && (a.limits.modelTurns === null || number(a.limits.modelTurns)) && number(a.limits.costCents)))) return false;
  }
  if (u.connectedApps !== undefined) {
    const apps = u.connectedApps as { apps?: unknown; requests?: unknown; proposals?: unknown } | null;
    if (!apps || !number(apps.apps) || !number(apps.requests) || !number(apps.proposals)) return false;
  }
  return true;
}

/**
 * Strategy 7 + L-15 on Settings → Billing: shows value-aligned meters (companies/entities,
 * accounting-firm clients, people with access, and document
 * storage), while confirming ledger entries are unlimited unless an explicit API quota is set.
 */
export default function UsagePanel() {
  const t = useArea(settingsAccessWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const uid = useAuthStore(s => s.user?.uid);
  const [version, setVersion] = useState(0);
  const key = JSON.stringify([workspaceId, uid, version]);
  const [result, setResult] = useState<{ key: string; usage?: Usage; error?: string } | null>(null);
  useEffect(() => {
    if (!workspaceId || !uid) return;
    let live = true;
    (async () => {
      const body = await runCommand<{ usage?: unknown }>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/usage` });
      if (!isUsage(body?.usage)) throw new Error(settingsAccessWords.t('usagePanel.serverReturnedInvalidUsageData'));
      return body.usage;
    })()
      .then(usage => { if (live) setResult({ key, usage }); })
      .catch(err => { if (live) setResult({ key, error: err instanceof Error ? err.message : settingsAccessWords.t('usagePanel.usageCouldNotBeLoaded') }); });
    return () => { live = false; };
  }, [workspaceId, uid, key]);
  if (!workspaceId || !uid) return null;
  const current = result?.key === key ? result : null;
  if (current?.error) return <section aria-label={t('usagePanel.usage')}><p role="alert">{fillNodes(t('usagePanel.couldNotLoadUsage'), { error: current.error, link: <button type="button" onClick={() => setVersion(v => v + 1)} className="min-h-11 underline">{t('usagePanel.retryLoadingUsage')}</button> })}</p></section>;
  if (!current?.usage) return <section aria-label={t('usagePanel.usage')}><p role="status">{t('usagePanel.loadingUsage')}</p></section>;
  const usage = current.usage;
  const planSourceLabel = usage.planSource && planSourceText(usage.planSource);
  const aiMonth = usage.assistant && typeof usage.assistant.providerCostCents === 'number' && usage.assistant.credits && typeof usage.assistant.credits.used === 'number'
    ? { providerCostCents: usage.assistant.providerCostCents, chargedCredits: usage.assistant.credits.used, markup: usage.assistant.credits.markup ?? DEFAULT_AI_MARKUP }
    : null;
  const formatCents = (n: number) => Number(n.toFixed(4)).toLocaleString(screenLocale(), { maximumFractionDigits: 4 });

  const rows: UsageMeterRow[] = [];

  if (usage.entries && typeof usage.entries.limit === 'number') {
    // QT1: the quota meters manually written journal entries for the current month, not every ledger row
    rows.push({ label: t('usagePanel.journalEntriesMonth'), used: usage.entries.used, limit: usage.entries.limit, refusal: t('usagePanel.customJournalEntryQuotaReached') });
  }
  if (usage.entities) {
    rows.push({ label: t('usagePanel.companiesEntities'), used: usage.entities.used, limit: usage.entities.limit });
  }
  if (usage.firmClients) {
    rows.push({ label: t('usagePanel.accountingFirmClients'), used: usage.firmClients.used, limit: usage.firmClients.limit });
  }
  const volume = usage.paymentVolumeCents;
  const volumeMoney = (amount: number) => formatCurrency(amount, volume?.currency);
  if (volume?.currency && volume.limit !== null) {
    rows.push({ label: t('usagePanel.onlinePaymentsMonth'), used: volume.used, limit: volume.limit, formatValue: volumeMoney,
      warning: t('usagePanel.moreThanYourPlanIncludes') });
  }
  rows.push({ label: t('usagePanel.peopleAccess'), used: usage.seats.used, limit: usage.seats.limit });
  rows.push({
    label: t('usagePanel.documentStorage'),
    used: usage.storageMb.used,
    limit: usage.storageMb.limit,
    formatValue: n => t('usagePanel.mb', { n: n.toLocaleString(screenLocale()) }),
  });
  if (usage.assistant?.limits) {
    // only answers that needed an AI model count; answers read straight from the books are free
    const refusal = t('usagePanel.assistantsAiLimitMonthReached');
    if (usage.assistant.limits.modelTurns !== null) rows.push({ label: t('usagePanel.assistantAnswersUsingAiMonth'), used: usage.assistant.modelTurns, limit: usage.assistant.limits.modelTurns, assistant: true, refusal });
    const credits = usage.assistant.credits;
    if (credits && !credits.unlimited) rows.push({
      label: t('usagePanel.aiCreditsMonthReset', { resetsOn: formatDate(credits.resetsOn) }),
      // compared unrounded with the limit, as the server does; rounded only for display
      used: credits.used,
      limit: credits.included + credits.granted,
      formatValue: n => t('usagePanel.credits', { n: Math.round(n).toLocaleString(screenLocale()) }),
      assistant: true, refusal,
    });
    else rows.push({
      label: t('usagePanel.assistantAiCostMonth'),
      used: Math.ceil(usage.assistant.costCents),
      limit: usage.assistant.limits.costCents,
      formatValue: cents => formatCurrency(cents, 'USD'),
      assistant: true, refusal,
    });
  }

  return (
    <section aria-labelledby="usage-title" className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="usage-title" className="text-sm font-bold text-[var(--text)]">
          {t('usagePanel.usagePlan', { name: planFor(usage.plan).name })}
        </h3>
        {usage.entries && usage.entries.limit === null && (
          <span className="text-xs text-[var(--pos)] dark:text-[var(--pos)] font-medium">
            {t('usagePanel.journalEntriesMonthUnlimitedEntries', { used: usage.entries.used.toLocaleString(screenLocale()) })}
          </span>
        )}
      </div>
      {(planSourceLabel || usage.hasSubscription !== undefined) && <div className="space-y-1 text-xs text-[var(--muted)]" aria-label={t('usagePanel.planBillingPolicy')}>
        {planSourceLabel && <p>
          {usage.tester ? t('usagePanel.accessPolicyTesterAccess', { planSourceLabel }) : t('usagePanel.accessPolicy', { planSourceLabel })}{usage.grantExpiresAt ? ` ${t('usagePanel.through', { grantExpiresAt: formatDate(usage.grantExpiresAt.slice(0, 10)) })}` : '.'}
        </p>}
        {usage.hasSubscription !== undefined && <p role="note">
          {usage.hasSubscription ? t('usagePanel.stripeSubscriptionRecordedAccessGrants', { value: usage.paymentStatus ? ` (${usage.paymentStatus})` : '' }) : t('teamSettings.noStripeSubscriptionRecordedWorkspace')}
        </p>}
      </div>}
      {!usage.unlimited && <p className="text-xs text-[var(--muted)]" role="note">{t('usagePanel.legacyResourceFiguresInformationalNot')}</p>}
      {volume?.currency && volume.limit === null && !usage.unlimited && <p className="text-xs text-[var(--muted)]" role="note">{t('usagePanel.onlinePaymentsMonthThereNo', { volumeMoney: volumeMoney(volume.used) })}</p>}
      {volume?.currency && !usage.unlimited && (volume.uncounted ?? 0) > 0 && <p className="text-xs text-[var(--muted)]" role="note">{volume.uncounted === 1 ? t('usagePanel.notCountedBecauseTheyHave') : t('usagePanel.notCountedBecauseTheyHave2', { uncounted: volume.uncounted ?? '' })}</p>}
      {(usage.assistant?.unpricedTurns ?? 0) > 0 && <p className="text-xs text-[var(--warn)] dark:text-[var(--warn)]" role="status">
        {usage.assistant!.unpricedTurns} {usage.assistant!.unpricedTurns === 1 ? t('usagePanel.aiTurnHasIncompleteCost') : t('usagePanel.aiTurnsHaveIncompleteCost')}
      </p>}
      {usage.unlimited ? (
        <div className="space-y-2">
          <p className="text-xs text-[var(--muted)]">
            {usage.assistant?.limits ? t('usagePanel.freeAccessGivenWorkspacePlan', { product: BRAND_NAME }) : t('usagePanel.freeAccessGivenWorkspacePlan2', { product: BRAND_NAME })}
          </p>
          {usage.assistant?.limits && <MeterRows rows={rows.filter(row => row.assistant)} />}
        </div>
      ) : <MeterRows rows={rows} />}
      {aiMonth && <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 text-xs space-y-1" aria-label={t('usagePanel.aiCostAndCredits')}>
        <p className="flex justify-between gap-2"><span>{t('usagePanel.providerCostMonth')}</span><span className="font-mono">{t('usagePanel.usdCentsAmount', { n: formatCents(aiMonth.providerCostCents) })}</span></p>
        <p className="flex justify-between gap-2"><span>{t('usagePanel.chargedCreditsMonth')}</span><span className="font-mono">{t('usagePanel.credits', { n: Math.round(aiMonth.chargedCredits).toLocaleString(screenLocale()) })}</span></p>
        <p role="note" className="text-[var(--muted)]">{t('usagePanel.failedCallsCoveredByMarkup', { markup: Math.round(aiMonth.markup * 100) })}</p>
      </div>}
      {(usage.connectedApps?.apps ?? 0) > 0 && <p className="text-xs text-[var(--muted)]" role="note">
        {t('usagePanel.connectedAppsToday', { apps: usage.connectedApps!.apps.toLocaleString(screenLocale()), requests: usage.connectedApps!.requests.toLocaleString(screenLocale()), proposals: usage.connectedApps!.proposals.toLocaleString(screenLocale()) })}
      </p>}
      <RecentAssistantTurns />
    </section>
  );
}

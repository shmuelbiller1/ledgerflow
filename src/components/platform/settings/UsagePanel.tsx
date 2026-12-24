import { planSourceText } from '../../../lib/planSourceText';
import { planFor } from '../../../lib/plans';
import React, { useEffect, useState } from 'react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { formatCurrency } from '../../../lib/utils';

import { BRAND_NAME } from '../../../config/brand';
import { runCommand } from '../../../lib/runCommand';
import { percentWidthStyle } from '../../../lib/percentBar';
import RecentAssistantTurns from './RecentAssistantTurns';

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
  assistant?: { month: string; turns: number; modelTurns: number; costCents: number; unpricedTurns?: number; limits: { modelTurns: number; costCents: number } | null;
    credits?: { included: number; granted: number; used: number; left: number; resetsOn: string; unlimited: boolean } };
}

/** Near a limit from 80% on, so it is seen before anything is refused. */
export const NEAR_LIMIT = 0.8;

function MeterRows({ rows }: { rows: UsageMeterRow[] }) {
  return <ul className="space-y-2 text-sm">
    {rows.map(({ label, used, limit, formatValue, refusal, warning }) => {
      const share = limit > 0 ? used / limit : 0;
      const fmt = formatValue || ((n: number) => n.toLocaleString());
      return <li key={label}>
        <div className="flex justify-between gap-2">
          <span>{label}</span>
          <span className="font-mono">{fmt(used)} of {fmt(limit)}</span>
        </div>
        <div className="mt-1 h-1.5 rounded bg-[var(--line)]" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used}>
          <div className={`h-1.5 rounded ${share >= 1 && !warning ? 'bg-[var(--neg)]' : share >= NEAR_LIMIT ? 'bg-[var(--warn)]' : 'bg-[var(--pos)]'}`} style={percentWidthStyle(Math.round(share * 100))} />
        </div>
        {warning ? share > 1 && <p role="status" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{warning}</p>
          : share >= 1 ? <p role={refusal ? 'alert' : 'status'} className="text-xs text-[var(--neg)]">{refusal ?? 'At or above the displayed reference value.'}</p>
          : share >= NEAR_LIMIT ? <p className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{refusal ? 'Near the limit.' : 'Near the displayed reference value.'}</p> : null}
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
    const a = u.assistant as { modelTurns?: unknown; costCents?: unknown; unpricedTurns?: unknown; limits?: { modelTurns?: unknown; costCents?: unknown } | null };
    if (a.unpricedTurns !== undefined && !(Number.isSafeInteger(a.unpricedTurns) && (a.unpricedTurns as number) >= 0)) return false;
    if (!number(a.modelTurns) || !number(a.costCents) || !(a.limits === null || (!!a.limits && number(a.limits.modelTurns) && number(a.limits.costCents)))) return false;
  }
  return true;
}

/**
 * Strategy 7 + L-15 on Settings → Billing: shows value-aligned meters (companies/entities,
 * accounting-firm clients, people with access, and document
 * storage), while confirming ledger entries are unlimited unless an explicit API quota is set.
 */
export default function UsagePanel() {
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
      if (!isUsage(body?.usage)) throw new Error('The server returned invalid usage data.');
      return body.usage;
    })()
      .then(usage => { if (live) setResult({ key, usage }); })
      .catch(err => { if (live) setResult({ key, error: err instanceof Error ? err.message : 'Usage could not be loaded.' }); });
    return () => { live = false; };
  }, [workspaceId, uid, key]);
  if (!workspaceId || !uid) return null;
  const current = result?.key === key ? result : null;
  if (current?.error) return <section aria-label="Usage"><p role="alert">Could not load usage: {current.error} <button type="button" onClick={() => setVersion(v => v + 1)} className="min-h-11 underline">Retry loading usage</button></p></section>;
  if (!current?.usage) return <section aria-label="Usage"><p role="status">Loading usage…</p></section>;
  const usage = current.usage;
  const planSourceLabel = usage.planSource && planSourceText(usage.planSource);

  const rows: UsageMeterRow[] = [];

  if (usage.entries && typeof usage.entries.limit === 'number') {
    // QT1: the quota meters manually written journal entries for the current month, not every ledger row
    rows.push({ label: 'Journal entries this month', used: usage.entries.used, limit: usage.entries.limit, refusal: 'The custom journal-entry quota is reached: new metered journal entries are refused until the quota resets or changes.' });
  }
  if (usage.entities) {
    rows.push({ label: 'Companies / entities', used: usage.entities.used, limit: usage.entities.limit });
  }
  if (usage.firmClients) {
    rows.push({ label: 'Accounting-firm clients', used: usage.firmClients.used, limit: usage.firmClients.limit });
  }
  const volume = usage.paymentVolumeCents;
  const volumeMoney = (amount: number) => formatCurrency(amount, volume?.currency);
  if (volume?.currency && volume.limit !== null) {
    rows.push({ label: 'Online payments this month', used: volume.used, limit: volume.limit, formatValue: volumeMoney,
      warning: 'More than your plan includes. Your payments keep working.' });
  }
  rows.push({ label: 'People with access', used: usage.seats.used, limit: usage.seats.limit });
  rows.push({
    label: 'Document storage',
    used: usage.storageMb.used,
    limit: usage.storageMb.limit,
    formatValue: n => `${n.toLocaleString()} MB`,
  });
  if (usage.assistant?.limits) {
    // only answers that needed an AI model count; answers read straight from the books are free
    const refusal = 'The assistant’s AI limit for this month is reached: questions that need AI are refused until next month or a plan change. Answers read straight from your books still work.';
    rows.push({ label: 'Assistant answers using AI (this month)', used: usage.assistant.modelTurns, limit: usage.assistant.limits.modelTurns, assistant: true, refusal });
    const credits = usage.assistant.credits;
    if (credits && !credits.unlimited) rows.push({
      label: `AI credits (this month, reset ${credits.resetsOn})`,
      // compared unrounded with the limit, as the server does; rounded only for display
      used: credits.used,
      limit: credits.included + credits.granted,
      formatValue: n => `${Math.round(n).toLocaleString()} credits`,
      assistant: true, refusal,
    });
    else rows.push({
      label: 'Assistant AI cost (this month)',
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
          Usage on the {planFor(usage.plan).name} plan
        </h3>
        {usage.entries && usage.entries.limit === null && (
          <span className="text-xs text-[var(--pos)] dark:text-[var(--pos)] font-medium">
            {usage.entries.used.toLocaleString()} journal entries this month · Unlimited entries
          </span>
        )}
      </div>
      {(planSourceLabel || usage.hasSubscription !== undefined) && <div className="space-y-1 text-xs text-[var(--muted)]" aria-label="Plan and billing policy">
        {planSourceLabel && <p>
          Access policy: {planSourceLabel}{usage.tester ? ' (tester access)' : ''}
          {usage.grantExpiresAt ? ` · through ${usage.grantExpiresAt.slice(0, 10)}` : ''}.
        </p>}
        {usage.hasSubscription !== undefined && <p role="note">
          {usage.hasSubscription
            ? `A Stripe subscription is recorded${usage.paymentStatus ? ` (${usage.paymentStatus})` : ''}. Access grants do not cancel it or stop its charges; review Settings → Billing & Plan for billing details.`
            : 'No Stripe subscription is recorded for this workspace.'}
        </p>}
      </div>}
      {!usage.unlimited && <p className="text-xs text-[var(--muted)]" role="note">Legacy resource figures are informational, not verified storage or billing meters. Displayed reference values do not establish that all related actions are refused; seat rules differ by entry point.</p>}
      {volume?.currency && volume.limit === null && !usage.unlimited && <p className="text-xs text-[var(--muted)]" role="note">Online payments this month: {volumeMoney(volume.used)}. There is no exchange rate right now to compare it with your plan.</p>}
      {volume?.currency && !usage.unlimited && (volume.uncounted ?? 0) > 0 && <p className="text-xs text-[var(--muted)]" role="note">Not counted, because they have no exchange rate: {volume.uncounted} online {volume.uncounted === 1 ? 'payment' : 'payments'}.</p>}
      {(usage.assistant?.unpricedTurns ?? 0) > 0 && <p className="text-xs text-[var(--warn)] dark:text-[var(--warn)]" role="status">
        {usage.assistant!.unpricedTurns} AI {usage.assistant!.unpricedTurns === 1 ? 'turn has' : 'turns have'} incomplete cost estimates. The displayed estimate is incomplete; it does not represent verified provider charges.
      </p>}
      {usage.unlimited ? (
        <div className="space-y-2">
          <p className="text-xs text-[var(--muted)]">
            Free access (given by {BRAND_NAME}): workspace plan capacity limits are waived.
            {usage.assistant?.limits ? ' AI assistant safety limits still apply:' : ''}
          </p>
          {usage.assistant?.limits && <MeterRows rows={rows.filter(row => row.assistant)} />}
        </div>
      ) : <MeterRows rows={rows} />}
      <RecentAssistantTurns />
    </section>
  );
}

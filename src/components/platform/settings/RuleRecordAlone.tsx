import React, { useState } from 'react';
import { toast } from 'sonner';
import type { AutoRule } from '../../../types';
import { ruleApprovedBy, ruleCannotRecordAlone } from '../../../lib/bankLineRules';
import { bookCurrencyFrom } from '../../../lib/bookCurrency';
import { previewNamedCommand, runNamedCommand } from '../../../lib/commandByName';
import { guestSession } from '../../../lib/db/guestDatabase';
import { workspaceRole } from '../../../lib/periodLock';
import { recordMatchesOn } from '../../../lib/scheduledWork';
import { formatCurrency } from '../../../lib/utils';
import { scheduledWork } from '../../../locales/areas/scheduled-work';
import { useArea } from '../../../locales/useArea';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useDialog } from '../../../hooks/useDialog';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';

interface Found { lines: string[]; recorded: number; asked: number }

/**
 * Settings → Rules, on one rule: an owner lets it record the bank lines it covers without asking (docs/PLAN.md §20), after
 * seeing what that would do to the lines that wait now. Rules that can never do it show nothing. The server holds the rule.
 */
export function RuleRecordAlone({ rule }: { rule: AutoRule }) {
  const t = useArea(scheduledWork);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const accounts = useLedgerStore(s => s.accounts);
  const isOwner = useCurrentRole() === 'owner';
  const [asking, setAsking] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  if (!workspace?.id || guestSession()) return null;

  const home = bookCurrencyFrom(workspace as never) ?? '';
  const approvedBy = ruleApprovedBy(rule, workspace.id);
  const working = approvedBy !== null && workspaceRole(workspace as never, approvedBy) === 'owner';
  const possible = !ruleCannotRecordAlone(rule, { accounts: accounts || [], currency: home });
  if (!rule.recordAlone && !(isOwner && possible)) return null;
  const on = recordMatchesOn(workspace, home);

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    try { await work(); } catch (err) { toast.error(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };
  const look = () => attempt(async () => {
    const { lines, counts } = await previewNamedCommand('autorule.recordalone', { id: rule.id, on: true }, workspace.id);
    const recorded = counts?.recorded ?? 0;
    setAsking({ lines: lines.slice(0, Math.min(recorded, 5)), recorded, asked: counts?.asked ?? 0 });
  });
  const change = (turnOn: boolean) => attempt(async () => {
    const saved = await runNamedCommand<{ rule: AutoRule }>('autorule.recordalone', { id: rule.id, on: turnOn }, { workspaceId: workspace.id });
    const { autoRules, setAutoRules } = useLedgerStore.getState();
    setAutoRules((autoRules as AutoRule[]).map(row => (row.id === rule.id ? { ...row, recordAlone: saved.rule.recordAlone } : row)));
    setAsking(null);
    toast.success(turnOn ? t('rule.saved') : t('rule.asksAgain'));
  });

  const name = rule.name || rule.id;
  return (
    <div className="mt-1 text-xs">
      {rule.recordAlone && <p className={working ? 'text-[var(--pos)]' : 'text-[var(--warn)]'}>{!working ? t('rule.stopped') : on ? t('rule.isOn') : t('rule.waits')}</p>}
      {isOwner && working && <button type="button" className="btn-quiet" disabled={busy} aria-label={t('rule.askFor', { name })} onClick={() => void change(false)}>{t('rule.ask')}</button>}
      {isOwner && !working && possible && <button type="button" className="btn-quiet" disabled={busy} aria-label={t('rule.offerFor', { name })} onClick={() => void look()}>{t('rule.offer')}</button>}
      {asking && (
        <Ask title={t('rule.title', { name })} close={() => setAsking(null)} foot={<>
          <button type="button" className="btn-quiet" onClick={() => setAsking(null)}>{t('rule.cancel')}</button>
          <button type="button" className="btn-tonal" disabled={busy} onClick={() => void change(true)}>{t('rule.yes')}</button>
        </>}>
          <p>{t('rule.what')}</p>
          <p className="font-semibold">{asking.recorded === 0 ? t('rule.none') : asking.recorded === 1 ? t('rule.one') : t('rule.many', { count: asking.recorded })}</p>
          {asking.lines.length > 0 && <ul className="list-disc ps-5">{asking.lines.map(line => <li key={line}><bdi>{line}</bdi></li>)}</ul>}
          {asking.asked > 0 && <p>{t('rule.stillAsks', { count: asking.asked })}</p>}
          <p className="text-[var(--muted)]">{on ? t('alone.isOn', { amount: formatCurrency(on.askAboveCents, home) }) : t('rule.switchOff')} {t('rule.tax')}</p>
        </Ask>
      )}
    </div>
  );
}

function Ask({ title, close, children, foot }: { title: string; close: () => void; children: React.ReactNode; foot: React.ReactNode }) {
  const { dialogProps, titleId } = useDialog(close);
  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="max-h-[90vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-6 text-sm text-[var(--text)]">
        <h2 id={titleId} className="text-lg font-bold">{title}</h2>
        {children}
        <div className="flex flex-wrap justify-end gap-2">{foot}</div>
      </div>
    </div>
  );
}

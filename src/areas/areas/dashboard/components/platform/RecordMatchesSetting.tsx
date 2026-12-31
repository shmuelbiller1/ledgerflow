import React, { useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { runNamedCommand } from '../../lib/commandByName';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { guestSession } from '../../lib/db/guestDatabase';
import { workspaceRole } from '../../lib/periodLock';
import { RECORD_MATCHES, recordMatchesOn, scheduledWorkOn } from '../../lib/scheduledWork';
import { formatCurrency, formatDate } from '../../lib/utils';
import { scheduledWork } from '../../locales/areas/scheduled-work';
import { useArea } from '../../locales/useArea';
import { MoneyInput } from '../ui/MoneyInput';

/**
 * Settings → Schedule: the one kind of daily work that writes to the books (docs/PLAN.md §20). Off until an owner turns it
 * on with their own amount; no amount is suggested. Everyone else sees whether it is on. The server holds the rule.
 */
export default function RecordMatchesSetting() {
  const t = useArea(scheduledWork);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const uid = useAuthStore(s => s.user?.uid);
  const isOwner = useCurrentRole() === 'owner';
  const [typed, setTyped] = useState<{ workspaceId: string; cents: number } | null>(null);
  const [saving, setSaving] = useState(false);

  // the sample books have no server that works at night
  if (!workspace?.id || guestSession()) return null;

  const home = bookCurrencyFrom(workspace as never) ?? '';
  const stored = workspace.scheduledWorkflows?.[RECORD_MATCHES];
  const on = scheduledWorkOn(workspace, RECORD_MATCHES);
  const working = recordMatchesOn(workspace, home);
  const cents = typed?.workspaceId === workspace.id ? typed.cents : working?.askAboveCents ?? 0;

  const change = async (turnOn: boolean) => {
    setSaving(true);
    try {
      await runNamedCommand('workspace.scheduledwork', { work: RECORD_MATCHES, on: turnOn, ...(turnOn ? { askAboveCents: cents } : {}) }, { workspaceId: workspace.id });
      // patch the store as it is now: the person may have signed out or switched account meanwhile
      const { workspaces: latest, setWorkspaces } = useAuthStore.getState();
      const next = { ...stored, ...(turnOn ? { askAboveCents: cents, currency: home } : {}), enabled: turnOn, byUid: uid, at: new Date().toISOString() };
      if (latest.some(w => w.id === workspace.id)) setWorkspaces(latest.map(w => (w.id === workspace.id ? { ...w, scheduledWorkflows: { ...w.scheduledWorkflows, [RECORD_MATCHES]: next } } : w)));
      setTyped(null);
      toast.success(turnOn ? t('alone.saved') : t('alone.turnedOff'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const setterLeft = Boolean(working && workspaceRole(workspace as never, working.byUid) !== 'owner');
  const status = !on ? t('alone.isOff')
    : !working ? t('alone.currency')
      : setterLeft ? t('alone.stopped')
        : t('alone.isOn', { amount: formatCurrency(working.askAboveCents, home) });

  return (
    <div className="rounded-lg border border-[var(--line)] p-3">
      <h3 className="text-sm font-bold text-[var(--text)]">{t('alone.title')}</h3>
      <p className="max-w-2xl text-xs text-[var(--muted)]">{t('alone.what')} {t('alone.rules')}</p>
      <p className="mt-1 max-w-2xl text-xs text-[var(--muted)]">{t('alone.never')}</p>
      <p data-testid="record-matches-state" className="mt-2 text-sm font-semibold text-[var(--text)]">{status}</p>
      {on && stored?.at && <p className="text-xs text-[var(--muted)]">{t('alone.since', { who: stored.byUid === uid ? t('alone.you') : t('alone.otherOwner'), date: formatDate(stored.at) })}</p>}
      {!isOwner && <p className="mt-1 text-xs text-[var(--muted)]">{t('ownersChange')}</p>}
      {isOwner && !home && <p className="mt-1 text-xs text-[var(--muted)]">{t('alone.needCurrency')}</p>}
      {isOwner && home && (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="record-matches-above" className="block text-xs font-bold text-[var(--text)]">{t('alone.above')} ({home})</label>
            <MoneyInput key={workspace.id} id="record-matches-above" value={cents} currency={home} emptyWhenZero disabled={saving}
              onChange={next => setTyped({ workspaceId: workspace.id, cents: next })}
              className="w-40 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]" />
          </div>
          <button type="button" className="btn-tonal" disabled={saving || cents <= 0 || (Boolean(working) && !setterLeft && cents === working?.askAboveCents)} onClick={() => void change(true)}>
            {working && !setterLeft ? t('alone.save') : t('alone.turnOn')}
          </button>
          {on && <button type="button" className="btn-quiet" disabled={saving} onClick={() => void change(false)}>{t('alone.turnOff')}</button>}
        </div>
      )}
    </div>
  );
}

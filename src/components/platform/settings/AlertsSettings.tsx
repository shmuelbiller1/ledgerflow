import { getIdToken } from '../../../firebase';
import { runCommand } from '../../../lib/runCommand';
import { guestSession, SAMPLE_WORKSPACE_ID } from '../../../lib/db/guestDatabase';
import { saveGuestAlerts } from '../../../lib/guestSettings';
import React, { useState } from 'react';
import { BellRing } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { alertSettingsProblem, DEFAULT_CLOSE_REMINDER_DAY, type AlertSettings } from '../../../lib/bookAlerts';
import { formatCurrency, minorToMajor, readAmountCents } from '../../../lib/utils';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { openBooksCurrency } from '../../../lib/currencyMinorUnits';

/**
 * Settings → Alerts (S-08, S-10, S-11): what the nightly check tells owners and accountants about
 * the books: a reminder to close last month from a chosen day, a budget overspent, and cash below a
 * chosen amount. Each is told once, in the bell (and turned off per person in its settings).
 */
const field = 'px-2 py-1.5 text-sm border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';

export default function AlertsSettings() {
  const t = useArea(settingsWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaces = useAuthStore(s => s.workspaces);
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const role = useCurrentRole();
  const canChange = role === 'owner' || role === 'accountant';
  const saved = workspace?.alerts || {};
  const currency = workspace?.currency || openBooksCurrency();
  const savedDay = saved.closeReminderDay === null ? null : (saved.closeReminderDay ?? DEFAULT_CLOSE_REMINDER_DAY);
  const [remind, setRemind] = useState(savedDay !== null);
  const [day, setDay] = useState(String(savedDay ?? DEFAULT_CLOSE_REMINDER_DAY));
  const [cashOn, setCashOn] = useState(saved.cashLowCents !== undefined && saved.cashLowCents !== null);
  const [cash, setCash] = useState(saved.cashLowCents ? String(minorToMajor(saved.cashLowCents, currency)) : '');
  const [budgets, setBudgets] = useState(saved.budgetAlerts !== false);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!workspace?.id) return;
    const alerts: AlertSettings = {
      closeReminderDay: remind ? Number(day) : null,
      cashLowCents: cashOn ? readAmountCents(cash, { currency }) ?? Number.NaN : null,
      budgetAlerts: budgets,
    };
    if (cashOn && (!cash.trim() || readAmountCents(cash, { currency }) === null)) { toast.error(t('alertsSettings.enterCashAmountBeTold')); return; }
    const problem = alertSettingsProblem(alerts);
    if (problem) { toast.error(problem); return; }
    setBusy(true);
    try {
      const sampleSession = guestSession();
      let savedAlerts: AlertSettings;
      if (sampleSession) {
        savedAlerts = saveGuestAlerts(workspace.id, alerts);
      } else {
        if (workspace.id === SAMPLE_WORKSPACE_ID) throw new Error(t('alertsSettings.sampleCompanyClosed'));
        const token = await getIdToken().catch(() => null);
        const data = await runCommand<{ alerts?: AlertSettings; message?: string }>({
          path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/alerts`,
          method: 'PUT',
          token,
          body: alerts,
        });
        if (!data.alerts) throw new Error(t('alertsSettings.alertsWereSavedButServer'));
        savedAlerts = data.alerts;
      }
      if (guestSession() !== sampleSession || useAuthStore.getState().currentWorkspaceId !== workspace.id) return;
      setWorkspaces(workspaces.map(w => (w.id === workspace.id ? { ...w, alerts: savedAlerts } : w)));
      toast.success(t('alertsSettings.alertsSaved'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const disabled = !canChange || busy;

  return (
    <section aria-labelledby="alerts-title" className="space-y-4">
      <div>
        <h2 id="alerts-title" className="text-lg font-bold text-[var(--text)] flex items-center gap-2"><BellRing className="w-5 h-5" aria-hidden="true" /> {t('alertsSettings.alerts')}</h2>
        <p className="text-sm text-[var(--muted)]">{guestSession() ? t('alertsSettings.sampleAlertSettingsSaveBrowser') : t('alertsSettings.checkedEveryNightOwnersAccountants')}</p>
      </div>

      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] divide-y divide-[var(--line)]">
        <fieldset className="p-4 space-y-2" disabled={disabled}>
          <legend className="sr-only">{t('alertsSettings.closeReminder')}</legend>
          <label className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
            <input type="checkbox" checked={remind} onChange={e => setRemind(e.target.checked)} />
            {t('alertsSettings.remindUsCloseLastMonth')}
          </label>
          {remind && (
            <label className="flex items-center gap-2 text-sm text-[var(--text)] pl-6">
              {t('alertsSettings.fromDay')}
              <select value={day} onChange={e => setDay(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} aria-label={t('alertsSettings.dayMonthCloseReminder')}>
                {Array.from({ length: 28 }, (_, i) => String(i + 1)).map(d => <option key={d} value={d}>{d}</option>)}
              </select>
              {t('alertsSettings.eachMonthUntilClosed')}
            </label>
          )}
        </fieldset>

        <fieldset className="p-4 space-y-2" disabled={disabled}>
          <legend className="sr-only">{t('alertsSettings.lowCash')}</legend>
          <label className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
            <input type="checkbox" checked={cashOn} onChange={e => setCashOn(e.target.checked)} />
            {t('alertsSettings.tellUsWhenCashRuns')}
          </label>
          {cashOn && (
            <label className="flex flex-wrap items-center gap-2 text-sm text-[var(--text)] pl-6">
              {t('alertsSettings.whenBankCashAccountsTogether')}
              <input value={cash} onChange={e => setCash(e.target.value)} inputMode="decimal" className={`input-field ${field} w-32`} dir="ltr"
                aria-label={t('alertsSettings.lowCashAmount', { currency })} placeholder={formatCurrency(500000, currency)} />
              <span className="text-xs text-[var(--muted)]">{currency}</span>
            </label>
          )}
        </fieldset>

        <fieldset className="p-4" disabled={disabled}>
          <legend className="sr-only">{t('alertsSettings.budgets')}</legend>
          <label className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
            <input type="checkbox" checked={budgets} onChange={e => setBudgets(e.target.checked)} />
            {t('alertsSettings.tellUsWhenAccountGoes')}
          </label>
          <p className="text-xs text-[var(--muted)] pl-6">{t('alertsSettings.budgetsAccountOnceItsMonth')}</p>
        </fieldset>
      </div>

      {canChange ? (
        <button type="button" disabled={busy} onClick={() => void save()} className="px-3 py-1.5 rounded bg-[var(--brass)] text-[var(--on-brass)] text-sm font-semibold disabled:opacity-50">
          {busy ? t('alertsSettings.saving') : t('alertsSettings.saveAlerts')}
        </button>
      ) : (
        <p className="text-xs text-[var(--muted)]">{t('alertsSettings.ownersAccountantsChangeAlerts')}</p>
      )}
    </section>
  );
}

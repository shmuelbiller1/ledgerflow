/**
 * #1470 E18: the owner switch for Flo's own recording, shown on Settings → Developer beside the
 * connected-app recording switches. The server holds the switch; the screen reads it on load and
 * saves it with a clear on/off.
 */
import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { runCommand } from '../../../lib/runCommand';
import { bookCurrencyFrom } from '../../../lib/bookCurrency';
import { formatCurrency } from '../../../lib/moneyFormat';
import { recordingLimitOn, type RecordMatchesSwitchWithDaily } from '../../../lib/scheduledWork';
import { floRecordingWords } from '../../../locales/areas/flo-recording';
import { useArea } from '../../../locales/useArea';
import { MoneyInput } from '../../ui/MoneyInput';

interface FloRecordingAnswer {
  recordAlone?: RecordMatchesSwitchWithDaily | null;
}

interface FloRecordingScopeState {
  workspaceId: string;
  recordAlone: RecordMatchesSwitchWithDaily | null;
  loaded: boolean;
  loadError: boolean;
}

export default function FloRecordingSetting() {
  const t = useArea(floRecordingWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaceId = workspace?.id ?? '';
  const home = bookCurrencyFrom(workspace as never) ?? '';
  const isOwner = useCurrentRole() === 'owner';
  const [scope, setScope] = useState<FloRecordingScopeState>({ workspaceId: '', recordAlone: null, loaded: false, loadError: false });
  const [saving, setSaving] = useState(false);
  const [typed, setTyped] = useState<{ workspaceId: string; cents: number } | null>(null);
  const [actionError, setActionError] = useState<{ workspaceId: string; message: string } | null>(null);

  useEffect(() => {
    let live = true;
    if (!workspaceId) return () => { live = false; };
    void runCommand<FloRecordingAnswer>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/flo-recording` })
      .then(body => {
        if (live) setScope({ workspaceId, recordAlone: body?.recordAlone ?? null, loaded: true, loadError: false });
      })
      .catch(() => {
        if (live) setScope({ workspaceId, recordAlone: null, loaded: true, loadError: true });
      });
    return () => { live = false; };
  }, [workspaceId]);

  if (!workspaceId) return null;

  const current = scope.workspaceId === workspaceId ? scope : { workspaceId, recordAlone: null, loaded: false, loadError: false };
  const recordAlone = current.recordAlone;
  const { loaded, loadError } = current;
  const errorMessage = actionError?.workspaceId === workspaceId ? actionError.message : '';
  const enabled = recordAlone?.enabled === true;
  const working = recordingLimitOn(recordAlone, home);
  const cents = typed?.workspaceId === workspaceId ? typed.cents : working?.askAboveCents ?? 0;
  const status = !loaded ? t('checking')
    : !enabled ? t('isOff')
      : working ? t('isOn', { amount: formatCurrency(working.askAboveCents, home) })
        : t('isOnNotWorking');

  const change = async (turnOn: boolean) => {
    if (saving || !workspaceId) return;
    setSaving(true);
    setActionError(null);
    try {
      const body = await runCommand<FloRecordingAnswer>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/flo-recording`,
        method: 'PATCH',
        body: turnOn ? { enabled: true, askAboveCents: cents } : { enabled: false },
      });
      setScope({ workspaceId, recordAlone: body?.recordAlone ?? null, loaded: true, loadError: false });
      setTyped(null);
      toast.success(turnOn ? (enabled ? t('savedAmount') : t('savedOn')) : t('savedOff'));
    } catch (err) {
      const message = err instanceof Error ? err.message : t('couldNotBeSaved');
      setActionError({ workspaceId, message });
      toast.error(message);
    } finally { setSaving(false); }
  };

  return (
    <section className="rounded-lg border border-[var(--line)] p-3 space-y-2">
      <div className="space-y-1">
        <h3 className="text-base font-black text-[var(--text)]">{t('title')}</h3>
        <p className="max-w-2xl text-xs text-[var(--muted)]">{t('what')} {t('never')}</p>
      </div>
      <p data-testid="flo-recording-state" className={`text-sm font-semibold ${enabled && working ? 'text-[var(--pos)]' : 'text-[var(--text)]'}`}>{status}</p>
      {loadError && <p role="alert" className="text-xs text-[var(--neg)]">{t('couldNotBeLoaded')}</p>}
      {!isOwner && <p className="text-xs text-[var(--muted)]">{t('onlyOwners')}</p>}
      {isOwner && !home && <p className="text-xs text-[var(--muted)]">{t('needCurrency')}</p>}
      {isOwner && home && loaded && !loadError && (
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="flo-recording-above" className="block text-xs font-bold text-[var(--text)]">{t('above')} ({home})</label>
            <MoneyInput key={workspaceId} id="flo-recording-above" value={cents} currency={home} emptyWhenZero disabled={saving}
              onChange={next => setTyped({ workspaceId, cents: next })}
              className="w-40 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]" />
          </div>
          <button type="button" className="btn-tonal" disabled={saving || cents <= 0 || (working !== null && cents === working.askAboveCents)} onClick={() => void change(true)}>
            {enabled ? t('saveAmount') : t('turnOn')}
          </button>
          {enabled && <button type="button" className="btn-quiet" disabled={saving} onClick={() => void change(false)}>{t('turnOff')}</button>}
        </div>
      )}
      {errorMessage && <p role="alert" className="text-xs text-[var(--neg)]">{errorMessage}</p>}
    </section>
  );
}

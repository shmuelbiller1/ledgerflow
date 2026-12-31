import React, { useState } from 'react';
import { runCommand } from '../../../lib/runCommand';
import { useArea } from '../../../locales/useArea';
import { scheduledWork } from '../../../locales/areas/scheduled-work';
import type { DailyRoundOffer } from '../../../lib/floTurn';

/**
 * Flo's daily-round offer: the cost is said on the card, and the round starts only when the person
 * presses the button. The server route calls the same runRoundForWorkspace with trigger "flo".
 */
export function FloDailyRoundOffer({ offer, workspaceId }: { offer: DailyRoundOffer; workspaceId: string }) {
  const t = useArea(scheduledWork);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [message, setMessage] = useState('');

  const run = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await runCommand<{ message?: string }>({
        path: `/api/v1/workspaces/${workspaceId}/daily-round/run`, method: 'POST', body: { trigger: 'flo' },
      });
      setMessage(result.message || '');
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="group" aria-label={t('round.runNow')} className="space-y-2 rounded-lg border border-[var(--line)] p-3 text-sm text-[var(--text)]" data-testid="flo-daily-round-offer">
      <p className="text-[var(--muted)]" data-testid="flo-daily-round-cost">{t('round.cost', { credits: offer.costCredits })}</p>
      {error && <p role="alert" className="text-[var(--neg)]">{error}</p>}
      {done ? (
        <p role="status" data-testid="flo-daily-round-done">{t('round.ran')}{message ? ` ${message}` : ''}</p>
      ) : (
        <button type="button" onClick={() => void run()} disabled={busy} aria-busy={busy} className="btn-primary" data-testid="flo-daily-round-run">
          {busy ? t('round.running') : t('round.runNow')}
        </button>
      )}
    </div>
  );
}

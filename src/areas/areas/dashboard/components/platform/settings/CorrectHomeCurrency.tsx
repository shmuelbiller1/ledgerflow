import React, { useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { bookCurrencyFrom } from '../../../lib/bookCurrency';
import { previewNamedCommand, runNamedCommand } from '../../../lib/commandByName';
import { WORLD_CURRENCIES } from '../../../lib/currencyMinorUnits';
import { guestSession } from '../../../lib/db/guestDatabase';
import type { CorrectionBlocker } from '../../../lib/homeCurrencyCorrection';
import { ServerCommandError } from '../../../lib/runCommand';
import { correctCurrency } from '../../../locales/areas/correct-currency';
import { useArea } from '../../../locales/useArea';
import ExpandableSection from '../../ui/ExpandableSection';

type Found = { to: string } & ({ counts: Record<string, number> } | { blockers: CorrectionBlocker[]; currencies: string[] });

/**
 * Settings → Currencies: the home currency was picked wrong when the books were opened (#1319 ANY-8 a). The server checks
 * first and says before and after; nothing changes until the owner presses the second button. The rule is the server's.
 */
export default function CorrectHomeCurrency() {
  const t = useArea(correctCurrency);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const isOwner = useCurrentRole() === 'owner';
  const [to, setTo] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState<'check' | 'correct' | null>(null);
  const home = bookCurrencyFrom(workspace as never) ?? '';

  // the sample books have no server to correct them
  if (!workspace?.id || !home || guestSession()) return null;
  const words = { home, to };

  const ask = async (step: 'check' | 'correct') => {
    setBusy(step);
    try {
      const input = { from: home, to };
      if (step === 'check') {
        const preview = await previewNamedCommand('workspace.correctcurrency', input, workspace.id);
        setFound({ to, counts: preview.counts ?? {} });
        return;
      }
      await runNamedCommand('workspace.correctcurrency', input, { workspaceId: workspace.id });
      // patch the store as it is now: the person may have signed out or switched account meanwhile
      const { workspaces: latest, setWorkspaces } = useAuthStore.getState();
      if (latest.some(w => w.id === workspace.id)) setWorkspaces(latest.map(w => (w.id === workspace.id ? { ...w, currency: to } : w)));
      setFound(null);
      setTo('');
      toast.success(t('done', words));
    } catch (error) {
      const details = error instanceof ServerCommandError ? (error.body as { details?: { blockers?: CorrectionBlocker[]; currencies?: string[] } } | undefined)?.details : undefined;
      if (details?.blockers?.length) setFound({ to, blockers: details.blockers, currencies: details.currencies ?? [] });
      else { setFound(null); toast.error(error instanceof Error ? error.message : String(error)); }
    } finally {
      setBusy(null);
    }
  };

  return (
    <ExpandableSection title={t('title', words)} dataTestId="correct-home-currency">
      <div className="space-y-3">
        <p className="max-w-2xl text-sm text-[var(--text)]">{t('what', words)}</p>
        <p className="max-w-2xl text-sm text-[var(--muted)]">{t('moved', words)}</p>
        {!isOwner ? <p className="text-sm text-[var(--muted)]">{t('owners')}</p> : (
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="correct-currency-to" className="block text-xs font-bold text-[var(--text)]">{t('right')}</label>
              <select id="correct-currency-to" value={to} disabled={busy !== null} className="input-field min-h-11 w-48"
                onChange={event => { setTo(event.target.value); setFound(null); }}>
                <option value="">{t('choose')}</option>
                {WORLD_CURRENCIES.filter(code => code !== home).map(code => <option key={code} value={code}>{code}</option>)}
              </select>
            </div>
            <button type="button" className="btn-tonal min-h-11" disabled={!to || busy !== null} onClick={() => ask('check')}>{busy === 'check' ? t('checking') : t('check')}</button>
          </div>
        )}
        <div aria-live="polite">
          {found && 'counts' in found && (
            <div className="space-y-3 rounded-lg border border-[var(--line)] p-3 text-sm text-[var(--text)]">
              <p><span className="text-[var(--muted)]">{t('before')}:</span> <bdi>100 {home}</bdi> · <span className="text-[var(--muted)]">{t('after')}:</span> <strong><bdi>100 {found.to}</bdi></strong></p>
              <ul className="list-disc space-y-1 ps-5">
                <li>{found.counts.records ? t(found.counts.records === 1 ? 'records.one' : 'records.many', { count: found.counts.records }) : t('none')}</li>
                {found.counts.sentInvoices > 0 && <li>{t(found.counts.sentInvoices === 1 ? 'sent.one' : 'sent.many', { ...words, count: found.counts.sentInvoices })}</li>}
                {found.counts.matching > 0 && <li>{t('matching', words)}</li>}
              </ul>
              <button type="button" className="btn-primary min-h-11" disabled={busy !== null} onClick={() => ask('correct')}>{busy === 'correct' ? t('correcting') : t('correct', words)}</button>
            </div>
          )}
          {found && 'blockers' in found && (
            <div className="space-y-2 rounded-lg border border-[var(--line)] p-3 text-sm text-[var(--text)]">
              <p className="font-semibold">{t('blocked')}</p>
              <ul className="list-disc space-y-1 ps-5">
                {found.blockers.map(blocker => <li key={blocker}>{t(`why.${blocker}`, { ...words, currencies: found.currencies.join(', ') })}</li>)}
              </ul>
              <p className="text-[var(--muted)]">{t('newBooks')}</p>
            </div>
          )}
        </div>
      </div>
    </ExpandableSection>
  );
}

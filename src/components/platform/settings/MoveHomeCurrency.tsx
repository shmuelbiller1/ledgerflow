import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { bookCurrencyFrom } from '../../../lib/bookCurrency';
import { previewNamedCommand, runNamedCommand } from '../../../lib/commandByName';
import { WORLD_CURRENCIES } from '../../../lib/currencyMinorUnits';
import { guestSession } from '../../../lib/db/guestDatabase';
import { formatCurrency } from '../../../lib/moneyFormat';
import type { MoveBlocker } from '../../../lib/moveHomeCurrency';
import { fetchReadingRate, rateDay, typedRate } from '../../../lib/readingCurrency';
import { ServerCommandError } from '../../../lib/runCommand';
import { todayKey } from '../../../lib/suggestionRanking';
import { formatDate } from '../../../lib/utils';
import { moveCurrency } from '../../../locales/areas/move-currency';
import { shellWords } from '../../../locales/areas/shell-words';
import { useArea } from '../../../locales/useArea';
import type { Workspace } from '../../../types';
import ExpandableSection from '../../ui/ExpandableSection';

type Blocked = { blockers: Array<MoveBlocker | 'tooMany' | 'future'>; receivablesGapCents?: number; payablesGapCents?: number };
type Found = { counts: Record<string, number> } | Blocked;
const LEFT = ['draftDocuments', 'recurring', 'budgets', 'estimates', 'purchaseOrders', 'employees', 'inventory', 'bankLines'] as const;

/**
 * Settings → Currencies: the business moved to another home currency (#1319 ANY-8 b). The person picks a day and confirms the
 * rates; the server says what crosses, or why it cannot yet; nothing happens before the last button. The rules are the server's.
 */
export default function MoveHomeCurrency() {
  const t = useArea(moveCurrency);
  const tShell = useArea(shellWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const me = useAuthStore(s => s.user?.uid);
  const oldBooks = useAuthStore(s => s.workspaces.some(w => w.id === workspace?.movedFrom?.workspaceId));
  const isOwner = useCurrentRole() === 'owner';
  const [today] = useState(() => todayKey());
  const [to, setTo] = useState('');
  const [date, setDate] = useState(today);
  const [asked, setAsked] = useState<string[]>([]);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [suggested, setSuggested] = useState<Record<string, number>>({});
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState<'check' | 'move' | null>(null);
  const home = bookCurrencyFrom(workspace as never) ?? '';
  const currencies = [home, ...asked].filter(currency => currency && currency !== to);
  const wanted = currencies.join(',');
  const day = rateDay(date, today);

  useEffect(() => {
    if (!to || !wanted || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
    let live = true;
    for (const currency of wanted.split(',')) {
      void fetchReadingRate(currency, to, day, today).then(rate => { if (live && rate) setSuggested(all => ({ ...all, [`${currency}>${to}@${day}`]: rate })); });
    }
    return () => { live = false; };
  }, [to, wanted, day, today]);

  // the sample books have no server to move them
  if (!workspace?.id || !home || guestSession()) return null;
  const text = (currency: string) => typed[currency] ?? String(suggested[`${currency}>${to}@${day}`] ?? '');
  const rates = Object.fromEntries(currencies.map(currency => [currency, typedRate(text(currency))]));
  const ready = Boolean(to && date && currencies.every(currency => rates[currency]));
  const words = { home, to };
  const open = (id: string) => useAuthStore.getState().setCurrentWorkspaceId(id);
  const change = (update: () => void) => { update(); setFound(null); };

  const ask = async (step: 'check' | 'move') => {
    setBusy(step);
    try {
      const input = { from: home, to, date, rates };
      if (step === 'check') { setFound({ counts: (await previewNamedCommand('workspace.movecurrency', input, workspace.id)).counts ?? {} }); return; }
      const done = await runNamedCommand('workspace.movecurrency', input, { workspaceId: workspace.id }) as { newWorkspaceId: string; name: string };
      // both sets of books are known here before the next refresh, so the way to the new ones is there at once
      const { workspaces: latest, setWorkspaces } = useAuthStore.getState();
      const rate = Number(rates[home]);
      const link = (id: string, name: string, currency: string) => ({ workspaceId: id, name, currency, date, rate });
      if (latest.some(w => w.id === workspace.id)) {
        const next = { id: done.newWorkspaceId, uid: workspace.uid, name: done.name, businessType: workspace.businessType, currency: to, createdAt: new Date().toISOString(), movedFrom: link(workspace.id, workspace.name, home) } as Workspace;
        setWorkspaces([...latest.filter(w => w.id !== next.id).map(w => (w.id === workspace.id ? { ...w, movedTo: link(next.id, next.name, to) } : w)), next]);
      }
      setFound(null);
      toast.success(t('done', words));
    } catch (error) {
      const details = error instanceof ServerCommandError ? (error.body as { details?: Blocked & { missingRates?: string[] } } | undefined)?.details : undefined;
      if (!details?.blockers?.length) { setFound(null); toast.error(error instanceof Error ? error.message : String(error)); return; }
      if (details.missingRates?.length) setAsked(before => [...new Set([...before, ...details.missingRates!])]);
      setFound(details);
    } finally {
      setBusy(null);
    }
  };
  const reopen = async () => {
    setBusy('move');
    try {
      await runNamedCommand('workspace.reopenmoved', {}, { workspaceId: workspace.id });
      const { workspaces: latest, setWorkspaces } = useAuthStore.getState();
      setWorkspaces(latest.map(w => (w.id === workspace.id ? { ...w, movedTo: undefined } : w)));
      toast.success(t('reopened'));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const from = workspace.movedFrom;
  const continues = from && (
    <div className="flex flex-wrap items-center gap-3 text-sm text-[var(--text)]">
      <p>{t('from', { name: from.name, home: from.currency, date: formatDate(from.date), rate: from.rate, to: home })}</p>
      {oldBooks && <button type="button" className="btn-tonal min-h-11" onClick={() => open(from.workspaceId)}>{t('openOld')}</button>}
    </div>
  );
  if (workspace.movedTo) {
    return (
      <div className="space-y-3 rounded-lg border border-[var(--line)] p-3 text-sm text-[var(--text)]">
        {continues}
        <p>{tShell('banner', { date: formatDate(workspace.movedTo.date), currency: workspace.movedTo.currency })}</p>
        {isOwner && <><p className="text-[var(--muted)]">{t('back')}</p><button type="button" className="btn-tonal min-h-11" disabled={busy !== null} onClick={reopen}>{t('reopen')}</button></>}
      </div>
    );
  }

  const counts = found && 'counts' in found ? found.counts : null;
  const again = counts ? [t('people'), t('banks'), ...LEFT.filter(kind => counts[kind] > 0).map(kind => t(`left.${kind}`))].join(', ') : '';
  return (
    <>
      {continues}
      <ExpandableSection title={t('title')} dataTestId="move-home-currency">
        <div className="space-y-3">
          <p className="max-w-2xl text-sm text-[var(--text)]">{t('what')}</p>
          {!isOwner || workspace.uid !== me ? <p className="text-sm text-[var(--muted)]">{t('owners')}</p> : (
            <>
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label htmlFor="move-currency-to" className="block text-xs font-bold text-[var(--text)]">{t('to')}</label>
                  <select id="move-currency-to" value={to} disabled={busy !== null} className="input-field min-h-11 w-48" onChange={event => change(() => { setTo(event.target.value); setTyped({}); })}>
                    <option value="">{t('choose')}</option>
                    {WORLD_CURRENCIES.filter(code => code !== home).map(code => <option key={code} value={code}>{code}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="move-currency-date" className="block text-xs font-bold text-[var(--text)]">{t('date')}</label>
                  <input id="move-currency-date" type="date" value={date} disabled={busy !== null} className="input-field min-h-11" onChange={event => change(() => setDate(event.target.value))} />
                </div>
                {to && currencies.map(currency => (
                  <div key={currency}>
                    <label htmlFor={`move-rate-${currency}`} className="block text-xs font-bold text-[var(--text)]">{t('rate', { currency, to })}</label>
                    <input id={`move-rate-${currency}`} type="text" inputMode="decimal" value={text(currency)} disabled={busy !== null} className="input-field min-h-11 w-36"
                      onChange={event => change(() => setTyped(all => ({ ...all, [currency]: event.target.value })))} />
                  </div>
                ))}
                <button type="button" className="btn-tonal min-h-11" disabled={!ready || busy !== null} onClick={() => ask('check')}>{busy === 'check' ? t('checking') : t('check')}</button>
              </div>
              {to && <p className="text-xs text-[var(--muted)]">{t('rateHelp')}</p>}
            </>
          )}
          <div aria-live="polite">
            {counts && (
              <div className="space-y-3 rounded-lg border border-[var(--line)] p-3 text-sm text-[var(--text)]">
                <p>{t('worth')}: <span className="text-[var(--muted)]">{t('now')}</span> <bdi>{formatCurrency(counts.oldNetCents, home)}</bdi> · <span className="text-[var(--muted)]">{t('then')}</span> <strong><bdi>{formatCurrency(counts.newNetCents, to)}</bdi></strong></p>
                <ul className="list-disc space-y-1 ps-5">
                  <li>{t('records', { count: counts.records })}</li>
                  <li>{counts.documents ? t(counts.documents === 1 ? 'documents.one' : 'documents.many', { count: counts.documents }) : t('documents.none')}</li>
                  <li>{t('again', { list: again })}</li>
                  <li>{t('accountant')}</li>
                </ul>
                <button type="button" className="btn-primary min-h-11" disabled={busy !== null} onClick={() => ask('move')}>{busy === 'move' ? t('moving') : t('move', words)}</button>
              </div>
            )}
            {found && 'blockers' in found && (
              <div className="space-y-2 rounded-lg border border-[var(--line)] p-3 text-sm text-[var(--text)]">
                <p className="font-semibold">{t('blocked')}</p>
                <ul className="list-disc space-y-1 ps-5">
                  {found.blockers.map(blocker => <li key={blocker}>{t(`why.${blocker}`, { ...words, customers: formatCurrency(found.receivablesGapCents ?? 0, home), vendors: formatCurrency(found.payablesGapCents ?? 0, home) })}</li>)}
                </ul>
              </div>
            )}
          </div>
        </div>
      </ExpandableSection>
    </>
  );
}

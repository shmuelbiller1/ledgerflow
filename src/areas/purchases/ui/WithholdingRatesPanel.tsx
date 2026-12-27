import React, { useId, useState } from 'react';
import { commonWords } from '../../../locales/areas/common';

import { X } from 'lucide-react';
import { toast } from 'sonner';
import InlineEdit from '../../../components/ui/InlineEdit';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { formatDecimal, formatMoney, readAmountCents } from '../../../lib/moneyFormat';
import { runCommand, writeWasAccepted } from '../../../lib/runCommand';
import type { TaxProfiles } from '../../../lib/tax/profile';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { useAuthStore } from '../../../stores/useAuthStore';
import { MAX_WITHHOLDING_RATE_NAME, withholdingRatesOf, withholdingRatesProblem, type WithholdingRate } from '../domain/withholdingRates';

type Row = Omit<WithholdingRate, 'id'> & { id?: string };

const percentOf = (text: string | number) => {
  const typed = String(text).trim().replace(',', '.').replace(/%$/, '');
  return typed === '' ? Number.NaN : Number(typed);
};

/** CA-18, Settings → Tax profiles: the named rates of tax withheld at source. A vendor names one on its own page. */
export default function WithholdingRatesPanel({ canEdit }: Readonly<{ canEdit: boolean }>) {
  const t = useArea(settingsWords);
  const id = useId();
  const currency = useBookCurrency();
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const rates = withholdingRatesOf(useAuthStore(s => s.getCurrentWorkspace()?.taxProfiles));
  const [draft, setDraft] = useState({ name: '', percent: '', from: '' });
  const [busy, setBusy] = useState(false);

  /** undefined = from the first payment; NaN = not an amount */
  const amountOf = (text: string | number) => {
    const typed = String(text).trim();
    if (!typed) return undefined;
    return readAmountCents(typed, { currency }) ?? Number.NaN;
  };
  const save = async (next: Row[], done: string) => {
    if (!workspaceId || busy) throw new Error(t('withholdingRates.notSaved'));
    setBusy(true);
    try {
      const answer = await runCommand<{ profiles?: TaxProfiles }>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/tax-profiles`, method: 'PUT', body: { withholdingRates: next, opened: rates },
      }).catch((error: unknown) => {
        // the server took it and only its answer was cut off: the list is read again with the books
        if (writeWasAccepted(error)) return {} as { profiles?: TaxProfiles };
        throw error;
      });
      const now = useAuthStore.getState();
      if (answer.profiles) now.setWorkspaces(now.workspaces.map(w => (w.id === workspaceId ? { ...w, taxProfiles: answer.profiles } : w)));
      if (now.currentWorkspaceId === workspaceId) toast.success(done);
    } finally {
      setBusy(false);
    }
  };
  const tell = (error: unknown) => { toast.error(error instanceof Error ? error.message : t('withholdingRates.notSaved')); };
  const changed = (rate: WithholdingRate, change: Partial<WithholdingRate>): Row[] => rates.map(row => (row.id === rate.id ? { ...row, ...change } : row));
  const savedText = (rate: WithholdingRate) => t('withholdingRates.saved', { name: rate.name });

  const added: Row = { name: draft.name.trim(), ratePercent: percentOf(draft.percent), yearlyFromCents: amountOf(draft.from) };
  const started = Boolean(draft.name.trim() && draft.percent.trim());
  const problem = started ? withholdingRatesProblem([...rates, added]) : null;
  const add = (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !started || problem) return;
    save([...rates, added], t('withholdingRates.saved', { name: added.name })).then(() => setDraft({ name: '', percent: '', from: '' })).catch(tell);
  };
  const box = 'min-h-11 rounded border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]';

  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4 text-sm">
      <div>
        <h3 id={`${id}-title`} className="font-semibold text-[var(--text)]">{t('withholdingRates.title')}</h3>
        <p className="text-xs text-[var(--muted)]">{t('withholdingRates.help')}</p>
      </div>
      {rates.length > 0 && (
        <ul className="divide-y divide-[var(--line)]">
          {rates.map(rate => (
            <li key={rate.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-1">
              <InlineEdit value={rate.name} display={<bdi>{rate.name}</bdi>} label={t('withholdingRates.nameOf', { name: rate.name })} canEdit={canEdit && !busy}
                validate={next => withholdingRatesProblem(changed(rate, { name: String(next).trim() }))}
                onSave={next => save(changed(rate, { name: String(next).trim() }), savedText(rate))} />
              <InlineEdit value={String(rate.ratePercent)} display={`${rate.ratePercent}%`} label={t('withholdingRates.percentOf', { name: rate.name })} canEdit={canEdit && !busy}
                validate={next => withholdingRatesProblem(changed(rate, { ratePercent: percentOf(next) }))}
                onSave={next => save(changed(rate, { ratePercent: percentOf(next) }), savedText(rate))} />
              <InlineEdit value={rate.yearlyFromCents ? formatDecimal(rate.yearlyFromCents, currency) : ''}
                display={rate.yearlyFromCents ? t('withholdingRates.fromAmount', { amount: formatMoney(rate.yearlyFromCents, currency) }) : t('withholdingRates.fromFirst')}
                label={t('withholdingRates.amountOf', { name: rate.name })} canEdit={canEdit && !busy}
                validate={next => withholdingRatesProblem(changed(rate, { yearlyFromCents: amountOf(next) }))}
                onSave={next => save(changed(rate, { yearlyFromCents: amountOf(next) }), savedText(rate))} />
              {canEdit && (
                <button type="button" disabled={busy} aria-busy={busy || undefined} aria-label={busy ? t('withholdingRates.removing', { name: rate.name }) : t('withholdingRates.remove', { name: rate.name })}
                  onClick={() => { save(rates.filter(row => row.id !== rate.id), t('withholdingRates.removed', { name: rate.name })).catch(tell); }}
                  className="btn-icon ms-auto min-h-11 min-w-11">
                  <X aria-hidden="true" className="h-4 w-4" />
                {busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form onSubmit={add} className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('withholdingRates.name')}
            <input value={draft.name} maxLength={MAX_WITHHOLDING_RATE_NAME} onChange={e => setDraft({ ...draft, name: e.target.value })} className={`input-field ${box} w-48`} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('withholdingRates.percent')}
            <input inputMode="decimal" value={draft.percent} onChange={e => setDraft({ ...draft, percent: e.target.value })} className={`input-field ${box} w-24`} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('withholdingRates.amount', { currency })}
            <input inputMode="decimal" value={draft.from} onChange={e => setDraft({ ...draft, from: e.target.value })} aria-describedby={`${id}-problem`} className={`input-field ${box} w-40`} />
          </label>
          <button type="submit" disabled={busy || !started || Boolean(problem)} aria-busy={busy || undefined} className="btn-tonal min-h-11">{busy ? t('withholdingRates.adding') : t('withholdingRates.add')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
          <p id={`${id}-problem`} role="status" className="w-full text-xs text-[var(--warn)]">{problem}</p>
        </form>
      )}
    </section>
  );
}

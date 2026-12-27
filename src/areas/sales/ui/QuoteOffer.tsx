import { EstimateLinesEditor } from '../../../components/sales/EstimateLinesEditor';
import { blankEstimateLine, type EstimateLineDraft } from '../../../lib/estimateLines';
import { formatMoney } from '../../../lib/moneyFormat';
import { estimatesWords } from '../../../locales/areas/estimates';
import { useArea } from '../../../locales/useArea';
import type { Estimate } from '../../../types';
import { extrasCents, extrasOf } from '../domain/quoteExtras';

/** On a new quote written as lines: a letter above them, and extras the customer may take or leave. */
export function QuoteOffer({ letter, onLetter, lines, extras, onExtras, currency, customerId }: {
  letter: string; onLetter: (letter: string) => void;
  /** the quote's own lines: what is ordered in any case */
  lines: EstimateLineDraft[];
  extras: EstimateLineDraft[]; onExtras: (extras: EstimateLineDraft[]) => void;
  currency: string; customerId?: string;
}) {
  const t = useArea(estimatesWords);
  return (
    <div className="space-y-3">
      <label className="block text-xs font-semibold text-[var(--text)]">{t('quoteOffer.letter')}
        <textarea value={letter} onChange={e => onLetter(e.target.value)} maxLength={4000} rows={3} placeholder={t('quoteOffer.letterHint')}
          className="input-field mt-1 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs font-normal text-[var(--text)]" />
      </label>
      {extras.length > 0 ? (
        <div role="group" aria-label={t('quoteOffer.extras')}>
          <EstimateLinesEditor lines={extras} ordered={lines} onChange={onExtras} currency={currency} customerId={customerId} caption={t('quoteOffer.extras')} listId="estimate-extra-items" />
          <p className="mt-1 text-xs text-[var(--muted)]">{t('quoteOffer.extrasHelp')}</p>
        </div>
      ) : (
        <button type="button" onClick={() => onExtras([blankEstimateLine()])} className="min-h-11 text-xs font-semibold text-[var(--brass-text)] hover:underline">{t('quoteOffer.addExtras')}</button>
      )}
    </div>
  );
}

/** Under a quote's total: what its extras would add. */
export function ExtrasOffered({ quote, currency }: { quote: Estimate; currency: string }) {
  const t = useArea(estimatesWords);
  const cents = extrasCents(quote);
  return cents > 0 ? <div className="text-xs text-[var(--muted)]">{t('quoteOffer.offered', { amount: formatMoney(cents, currency) })}</div> : null;
}

/** When a person makes the quote an order: which extras the customer took. */
export function TakeExtras({ quote, currency, taken, onChange }: { quote: Estimate; currency: string; taken: string[]; onChange: (taken: string[]) => void }) {
  const t = useArea(estimatesWords);
  const offered = extrasOf(quote);
  if (!offered.length) return null;
  return (
    <fieldset className="w-full text-start text-xs">
      <legend className="font-semibold">{t('quoteOffer.which')}</legend>
      {offered.map(extra => (
        <label key={extra.key} className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={taken.includes(extra.key)} onChange={e => onChange(e.target.checked ? [...taken, extra.key] : taken.filter(key => key !== extra.key))} />
          <span className="min-w-0"><bdi>{extra.description}</bdi>{extra.quantity !== 1 && <> <bdi className="text-[var(--muted)] tabular-nums">{extra.quantity} × {formatMoney(extra.unitPriceCents, currency)}</bdi></>}</span> <span className="font-mono">{formatMoney(extra.amountCents, currency)}</span>
        </label>
      ))}
    </fieldset>
  );
}

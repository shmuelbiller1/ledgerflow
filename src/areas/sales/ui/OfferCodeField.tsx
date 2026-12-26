import { useId } from 'react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { codeAnswer, type PriceFor } from '../../../lib/priceLists';
import { salesWords } from '../../../locales/areas/sales';
import { useArea } from '../../../locales/useArea';

/** The code a customer gives for a price list (CA-22). It is here only in books that have a list with a code, or when the invoice has one. */
export function OfferCodeField({ asked, onChange }: { asked: PriceFor; onChange: (code: string) => void }) {
  const t = useArea(salesWords), id = useId();
  const lists = useAuthStore(s => s.getCurrentWorkspace()?.priceLists);
  if (!asked.code && !lists?.some(list => list.code)) return null;
  const answer = codeAnswer(lists, asked);
  const said = !asked.code ? '' : !answer ? t('offerCode.unknown') : answer.holds ? '' : t('offerCode.notHere');
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <label htmlFor={id} className="micro-label">{t('offerCode.code')}</label>
      <input id={id} value={asked.code || ''} maxLength={40} autoComplete="off" aria-describedby={`${id}-said`} onChange={e => onChange(e.target.value)}
        className="input-field w-40 min-h-11 px-3 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl font-mono uppercase" />
      <span id={`${id}-said`} role="status" className={said ? 'text-[var(--warn)]' : 'text-[var(--muted)]'}>{said || (answer && <>{t('offerCode.opens')} <bdi>{answer.list.name}</bdi></>)}</span>
    </div>
  );
}

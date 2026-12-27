import React, { useId, useState } from 'react';
import { payLinkProblem, type HowToPay } from '../../../lib/brandingConstants';
import { WORLD_CURRENCIES } from '../../../lib/currencyMinorUnits';
import { salesWords } from '../../../locales/areas/sales';
import { useArea } from '../../../locales/useArea';

const label = 'block text-xs font-semibold mb-1 text-[var(--text)]';
const input = 'w-full px-3 py-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]';

/** EASE P-16: what an unpaid invoice tells the customer about paying: words, a link, and other words for another currency. */
export function HowToPayFields({ value, onChange, inherits = false }: { value: HowToPay | undefined; onChange: (next: HowToPay) => void; inherits?: boolean }) {
  const words = useArea(salesWords);
  const id = useId();
  const [adding, setAdding] = useState('');
  const pay = value ?? {};
  const others = Object.keys(pay.currencies ?? {});
  const setCurrency = (code: string, text: string | null) => {
    const { [code]: _gone, ...rest } = pay.currencies ?? {};
    onChange({ ...pay, currencies: text === null ? rest : { ...pay.currencies, [code]: text } });
  };
  const problem = payLinkProblem(pay.link);
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-bold text-[var(--text)]">{words('howToPay.title')}</legend>
      <p className="text-xs text-[var(--muted)]">{words('howToPay.where')}{inherits ? ` ${words('howToPay.inherits')}` : ''}</p>
      <div>
        <label htmlFor={`${id}-text`} className={label}>{words('howToPay.details')}</label>
        <textarea id={`${id}-text`} dir="auto" rows={4} maxLength={600} value={pay.text ?? ''} placeholder={words('howToPay.example')} onChange={e => onChange({ ...pay, text: e.target.value })} className={`input-field ${input}`} />
      </div>
      {others.map(code => (
        <div key={code}>
          <label htmlFor={`${id}-${code}`} className={label}>{words('howToPay.detailsIn', { currency: code })}</label>
          <textarea id={`${id}-${code}`} dir="auto" rows={3} maxLength={600} value={pay.currencies?.[code] ?? ''} onChange={e => setCurrency(code, e.target.value)} className={`input-field ${input}`} />
          <button type="button" onClick={() => setCurrency(code, null)} className="btn-quiet">{words('howToPay.remove', { currency: code })}</button>
        </div>
      ))}
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label htmlFor={`${id}-other`} className={label}>{words('howToPay.otherCurrency')}</label>
          <select id={`${id}-other`} value={adding} onChange={e => setAdding(e.target.value)} className={`input-field ${input}`}>
            <option value="">{words('howToPay.choose')}</option>
            {WORLD_CURRENCIES.filter(code => !others.includes(code)).map(code => <option key={code} value={code}>{code}</option>)}
          </select>
        </div>
        <button type="button" disabled={!adding} onClick={() => { setCurrency(adding, ''); setAdding(''); }} className="btn-tonal">{words('howToPay.add')}</button>
      </div>
      <div>
        <label htmlFor={`${id}-link`} className={label}>{words('howToPay.link')}</label>
        <input id={`${id}-link`} type="url" dir="ltr" maxLength={300} value={pay.link ?? ''} placeholder="https://" aria-invalid={problem} aria-describedby={problem ? `${id}-problem` : undefined} onChange={e => onChange({ ...pay, link: e.target.value })} className={`input-field ${input}`} />
        {problem && <p id={`${id}-problem`} role="alert" className="mt-1 text-xs text-[var(--neg)]">{words('howToPay.linkWrong')}</p>}
      </div>
    </fieldset>
  );
}

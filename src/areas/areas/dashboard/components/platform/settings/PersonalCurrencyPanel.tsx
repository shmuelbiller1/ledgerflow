import React, { useId } from 'react';
import { toast } from 'sonner';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { currencyDefaultText } from '../../../locales/areas/currency-default';
import { useArea } from '../../../locales/useArea';
import { WORLD_CURRENCIES } from '../../../lib/currencyMinorUnits';
import { usePersonalCurrency } from '../../../lib/personalCurrency';

/** Settings → Appearance: the currency this person's new documents start in, in the open company (currencyDefaults.ts). */
export default function PersonalCurrencyPanel() {
  const id = useId();
  const t = useArea(currencyDefaultText);
  const home = useBookCurrency();
  const { currency, save } = usePersonalCurrency();
  const choose = (next: string) => {
    if (!save(next)) toast.error(t('notSaved'));
    else toast.success(next ? t('savedMe', { currency: next }) : t('removedMe'));
  };
  return (
    <div role="group" aria-labelledby={`${id}-title`} className="p-5 bg-[var(--panel)] border border-[var(--line)] rounded-xl space-y-3">
      <span id={`${id}-title`} className="text-xs font-bold uppercase tracking-wider text-[var(--text)]">{t('personalTitle')}</span>
      <label className="flex flex-col gap-1 text-sm text-[var(--muted)]">{t('personalLabel')}
        <select value={currency} onChange={e => choose(e.target.value)} className="input-field">
          <option value="">{t('personalNone', { currency: home })}</option>
          {[...new Set([home, ...(currency ? [currency] : []), ...WORLD_CURRENCIES])].map(code => <option key={code} value={code}>{code}</option>)}
        </select>
      </label>
      <p className="text-xs text-[var(--muted)]">{t('personalHelp')}</p>
    </div>
  );
}

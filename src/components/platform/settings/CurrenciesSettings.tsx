import React, { useMemo, useState } from 'react';
import { Coins } from 'lucide-react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useUIStore } from '../../../stores/useUIStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { currenciesInUse } from '../../../lib/exchangeRates';
import { ISO_CURRENCY_REFERENCE, ISO_CURRENCY_REFERENCE_AS_OF, searchIsoCurrencyReference } from '../../../lib/isoCurrencyReference';
import { isOpenBill, isOpenInvoice } from '../../../lib/txFilters';
import { formatDate } from '../../../lib/utils';
import FxRevaluationPanel from '../../finance/FxRevaluationPanel';
import CorrectHomeCurrency from './CorrectHomeCurrency';
import MoveHomeCurrency from './MoveHomeCurrency';
import { RowTable } from '../../ui/RowTable';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';
import { openBooksCurrency } from '../../../lib/currencyMinorUnits';

/**
 * Settings → Currencies (BB-02): the workspace's own currency, every other currency its invoices and
 * bills use (how many, how many still open, the last rate posted and when), the rates used over time
 * (Reports → Exchange Rates Used), and the month-end revaluation of what is still open (R-07), which
 * until now was only inside the currency converter. A rate is never invented: each document keeps
 * the rate it was posted at.
 */
export default function CurrenciesSettings() {
  const t = useArea(settingsWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const goToPage = useUIStore(s => s.goToPage);
  useLedgerCollections('bills', 'invoices');
  const home = workspace?.currency || openBooksCurrency();
  const [currencySearch, setCurrencySearch] = useState('');
  const referenceRows = useMemo(() => searchIsoCurrencyReference(currencySearch), [currencySearch]);
  const rows = useMemo(() => currenciesInUse(home, [
    ...(invoices || []).map(i => ({ currency: i.currency, exchangeRate: i.exchangeRate, date: i.date, open: isOpenInvoice(i) })),
    ...(bills || []).map(b => ({ currency: b.currency, exchangeRate: b.exchangeRate, date: b.date, open: isOpenBill(b) })),
  ]), [home, invoices, bills]);
  if (!workspace) return null;

  return (
    <section aria-labelledby="currencies-title" className="space-y-4">
      <div>
        <h2 id="currencies-title" className="text-lg font-bold text-[var(--text)] flex items-center gap-2"><Coins className="w-5 h-5" aria-hidden="true" /> {t('currenciesSettings.currencies')}</h2>
        <p className="text-sm text-[var(--muted)]">{fillNodes(t('currenciesSettings.booksKeptInvoiceBillAnother'), { home: <strong>{home}</strong>, home2: home })}</p>
      </div>
      {rows.length === 0 ? <p className="text-sm text-[var(--muted)]">{t('currenciesSettings.noInvoiceBillUsesAnother')}</p> : (
        <RowTable
          rowClassName="border-b border-[var(--line)]/50"
          caption={(<>{t('currenciesSettings.currenciesUsedBesides', { home })}</>)}
          rows={rows}
          rowKey={r => r.currency}
          tableClassName="w-full text-sm"
          headRowClassName="border-b border-[var(--line)] text-xs text-[var(--muted)]"
          bodyClassName=""
          columns={[
            { header: t('currenciesSettings.currency'), className: "text-left font-mono py-1", headClassName: "text-left font-semibold py-1", cell: (r) => r.currency },
            { header: t('currenciesSettings.invoicesBills'), align: 'right', className: "py-1", headClassName: "font-semibold py-1", cell: (r) => r.documents },
            { header: t('currenciesSettings.stillOpen'), align: 'right', className: "py-1", headClassName: "font-semibold py-1", cell: (r) => r.open },
            { header: t('currenciesSettings.lastRate1', { currency: home }), align: 'right', className: "font-mono py-1", headClassName: "font-semibold py-1", cell: (r) => r.lastRate ? t('currenciesSettings.on', { lastRate: r.lastRate, date: formatDate(r.lastDate || '') }) : '—' },
          ]}
        />
      )}
      <button type="button" onClick={() => goToPage({ tab: 'reports', sub: 'exchange-rates-used' })} className="text-sm text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline">
        {t('currenciesSettings.seeEveryRateUsedDay')}
      </button>

      <section aria-labelledby="currency-reference-title" className="space-y-3 border-t border-[var(--line)] pt-4">
        <div>
          <h3 id="currency-reference-title" className="text-base font-semibold text-[var(--text)]">{t('currenciesSettings.iso4217CurrencyReference')}</h3>
          <p className="text-xs text-[var(--muted)]">{t('currenciesSettings.currentSixListOneData', { isoCurrencyReferenceAsOf: ISO_CURRENCY_REFERENCE_AS_OF })}</p>
        </div>
        <label htmlFor="currency-reference-search" className="block text-sm font-medium text-[var(--text)]">{t('currenciesSettings.searchCodeNameSymbol')}</label>
        <input
          id="currency-reference-search"
          type="search"
          value={currencySearch}
          onChange={event => setCurrencySearch(event.target.value)}
          placeholder={t('currenciesSettings.eGUsdYen')}
          className="input-field min-h-11 w-full sm:max-w-lg rounded border border-[var(--line)] bg-[var(--surface)] px-3 text-[var(--text)]"
        />
        <p className="text-xs text-[var(--muted)]" aria-live="polite">{t('currenciesSettings.showingCurrencyCodes', { count: referenceRows.length, count2: ISO_CURRENCY_REFERENCE.length })}</p>
        {referenceRows.length === 0 ? <p className="text-sm text-[var(--muted)]">{t('currenciesSettings.noIso4217CurrenciesMatch')}</p> : (
          <div role="region" aria-label={t('currenciesSettings.iso4217CurrencyList')} tabIndex={0} /* NOSONAR: named scroll region must be keyboard focusable */ className="max-h-[32rem] overflow-auto rounded border border-[var(--line)]">
            <RowTable
              rowClassName="border-t border-[var(--line)]/50"
              caption={(<>{t('currenciesSettings.iso4217CurrencyCodesNames')}</>)}
              rows={referenceRows}
              rowKey={currency => currency.code}
              tableClassName="w-full text-sm"
              headRowClassName="sticky top-0 bg-[var(--panel)] text-xs text-[var(--muted)]"
              bodyClassName=""
              columns={[
                { header: t('currenciesSettings.code'), className: "px-3 py-1.5 text-left font-mono", headClassName: "px-3 py-2 text-left", cell: (currency) => currency.code },
                { header: t('currenciesSettings.currency'), className: "px-3 py-1.5", headClassName: "px-3 py-2 text-left", cell: (currency) => currency.name },
                { header: t('currenciesSettings.symbol'), className: "px-3 py-1.5 font-mono", headClassName: "px-3 py-2 text-left", cellProps: (currency) => ({ 'aria-label': currency.symbol ? t('currenciesSettings.symbol2', { symbol: currency.symbol }) : t('currenciesSettings.noSymbolListedUse', { code: currency.code }) }), cell: (currency) => currency.symbol ?? currency.code },
                { header: t('currenciesSettings.minorUnitDigits'), align: 'right', className: "px-3 py-1.5 tabular-nums", headClassName: "px-3 py-2", cell: (currency) => currency.minorUnitDigits ?? 'N.A.' },
                { header: t('currenciesSettings.numericCode'), align: 'right', className: "px-3 py-1.5 font-mono", headClassName: "px-3 py-2", cell: (currency) => currency.numeric },
              ]}
            />
          </div>
        )}
      </section>
      {rows.some(r => r.open > 0) && <FxRevaluationPanel />}
      {!workspace.movedTo && <CorrectHomeCurrency key={workspace.id} />}
      <MoveHomeCurrency key={`move-${workspace.id}`} />
    </section>
  );
}

import { ClearSearchButton } from '../ui/ClearSearchButton';
import React, { useState } from 'react';
import { REPORT_TABS_REGISTRY } from '../../config/registry';
import { reportQuestion } from '../../lib/reportQuestions';
import { starredReports } from '../../lib/starredReports';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useReportText } from './useReportText';
import ExpandableSection from '../ui/ExpandableSection';
import { businessKinds } from '../../lib/businessKinds';
import { reportPickerWords } from '../../locales/areas/report-picker';
import { useArea } from '../../locales/useArea';

type GroupId = 'statements' | 'sales' | 'purchases' | 'stock' | 'tax' | 'banking' | 'analysis';
const GROUP_ORDER: GroupId[] = ['statements', 'sales', 'purchases', 'stock', 'tax', 'banking', 'analysis'];
const REPORT_GROUP: Record<string, GroupId> = {
  'my-pages': 'statements',
  pnl: 'statements',
  'balance-sheet': 'statements',
  'balance-sheet-by-label': 'statements',
  'cash-flow': 'statements',
  'general-ledger': 'statements',
  'trial-balance': 'statements',
  'party-linked-trial-balance': 'statements',
  'journal-sheet': 'statements',
  'account-balances-as-of': 'statements',
  'group-summary': 'statements',
  'by-label': 'statements',
  cashflow: 'statements',
  'deferred-revenue-waterfall': 'statements',
  'open-advances': 'statements',

  'sales-trends': 'sales',
  'sales-payment-summary': 'sales',
  'sales-by-item': 'sales',
  'sales-by-territory': 'sales',
  'gross-profit-by-customer': 'sales',
  'gross-margin-by-item-group': 'sales',
  'profitability-by': 'sales',
  'work-in-progress': 'sales',
  'held-back': 'sales',
  'transactions-by-customer': 'sales',
  'customer-period-summary': 'sales',
  'customer-balance-summary': 'sales',
  'contact-balance-summary': 'sales',
  'customer-cohorts': 'sales',
  'customer-lifetime-value': 'sales',
  'customer-quotes': 'sales',
  'quote-versions': 'sales',
  'customer-item-codes': 'sales',
  'shipping-methods': 'sales',
  'sales-tax-holidays': 'tax',
  'tax-returns-by-registration': 'tax',
  'sales-tax-by-place': 'tax',
  'rule-outcomes': 'tax',
  'il-allocation-numbers': 'tax',
  'purchase-trends': 'purchases',
  'purchase-price-variance': 'purchases',
  'vendor-quotes-compare': 'purchases',
  'bill-retention': 'purchases',
  'vendor-scorecard': 'purchases',
  'vendor-price-history': 'purchases',
  'three-way-match': 'purchases',
  'transactions-by-vendor': 'purchases',
  'supplier-period-summary': 'purchases',
  'vendor-balance-summary': 'purchases',
  'transactions-by-reference': 'purchases',
  'payment-period-by-invoice-date': 'purchases',

  'inventory-valuation': 'stock',
  'inventory-details': 'stock',
  'stock-aging': 'stock',
  'slow-moving-stock': 'stock',
  'inactive-items': 'stock',
  'item-register': 'stock',
  'one-sided-transfers': 'stock',
  'expiring-lots': 'stock',
  'stock-transfers': 'stock',
  'kit-assembly': 'stock',
  'standard-cost-variance': 'stock',
  'work-orders': 'stock',
  'aged-inventory-by-lot': 'stock',
  'stock-value-by-location-lot': 'stock',
  'landed-cost-preview': 'stock',
  'cycle-count': 'stock',
  'reorder-suggestions': 'stock',
  'backorders': 'stock',
  'blanket-orders': 'stock',
  depreciation: 'stock',
  'depreciation-ledger': 'stock',
  'goods-not-billed': 'stock',
  'bank-clearance': 'banking',
  'asset-register': 'stock',
  'stock-sources-uses': 'stock',
  'bank-related-stock': 'stock',

  'us-filing-calendar': 'tax',
  'israeli-document-types': 'tax',
  'us-1099-preview': 'tax',
  'entity-filings': 'tax',
  'tax-code-suggestions': 'tax',
  'us-nexus-watch': 'tax',
  'israel-advance-tax': 'tax',
  'israel-self-employment-ni': 'tax',
  'mileage-rates': 'tax',
  'tax-liability': 'tax',
  'vendor-withholding': 'tax',
  'customer-tax-certificates': 'tax',
  'vendor-tax-records': 'tax',
  'discount-mismatch': 'tax',
  'registration-threshold-watch': 'tax',
  'ec-sales-list': 'tax',
  'intrastat': 'tax',
  'use-tax-review': 'tax',
  'purchases-from-abroad': 'tax',
  'golden-tax-fixtures': 'tax',
  'us-quarter-journey': 'tax',
  'il-month-journey': 'tax',
  'il-annual-party-summary': 'tax',
  'tax-liability-by-entity': 'tax',
  'form-856': 'tax',
  'vendor-1099-readiness': 'tax',

  'bank-holidays': 'banking',
  'banking-validation': 'banking',
  'exchange-rates-used': 'banking',
  'bank-holidays-and-due-dates': 'banking',

  'financial-ratios': 'analysis',
  'delivery-notes': 'analysis',
  'milestone-billing': 'analysis',
  commission: 'analysis',
  commissions: 'analysis',
  'dunning-letters': 'analysis',
  'duplicate-bill-review': 'analysis',
  'duplicate-contact-review': 'analysis',
  'document-number-gaps': 'analysis',
  'cash-forecast-13-week': 'analysis',
  'customer-credit-limits': 'analysis',
  'record-notes': 'analysis',
  'serial-lot-lookup': 'analysis',
  'import-acceptance': 'analysis',
  'budget-actual': 'analysis',
  'expense-by-category': 'analysis',
  'expense-by-employee': 'analysis',
  'expense-policy-check': 'analysis',
  'expense-receipt-checklist': 'analysis',
  'inventory-turnover': 'analysis',
  'data-quality-checks': 'analysis',
  'sample-year-benchmark': 'analysis',
  'accountant-queue': 'analysis',
  'monthly-averages': 'analysis',
  'income-by-source': 'analysis',
  'record-retention-review': 'analysis',
};

const GROUP_LABEL: Record<GroupId, string> = {
  get statements() { return reportPickerWords.t('reportPicker.statements'); }, get sales() { return reportPickerWords.t('reportPicker.sales'); }, get purchases() { return reportPickerWords.t('reportPicker.purchases'); }, get stock() { return reportPickerWords.t('reportPicker.stock'); }, get tax() { return reportPickerWords.t('reportPicker.tax'); }, get banking() { return reportPickerWords.t('reportPicker.banking'); }, get analysis() { return reportPickerWords.t('reportPicker.analysis'); },
};

/** Native disclosure and select retain normal Tab, typing and platform keyboard behaviour. */
export default function ReportPicker({ activeTab, onSelect }: { activeTab: string; onSelect: (id: string) => void }) {
  const t = useArea(reportPickerWords);
  const reportText = useReportText();
  const language = useUIStore(s => s.language);
  const [query, setQuery] = useState('');
  const recent = useUIStore(s => s.recentReports);
  const recordRecent = useUIStore(s => s.recordRecentReport);
  const syncStatus = useUIStore(s => s.reportPreferencesStatus);
  const deviceError = useUIStore(s => s.reportPreferencesDeviceError);
  const pins = useUIStore(s => s.pinnedPages);
  const nameOf = (r: typeof REPORT_TABS_REGISTRY[number]) => r.label[language] || r.label.en;
  const label = (id: string) => { const report = REPORT_TABS_REGISTRY.find(r => r.id === id); return report ? nameOf(report) : id; };
  const filtered = REPORT_TABS_REGISTRY.filter(r => `${r.label.en} ${r.label.he} ${r.id} ${reportQuestion(r.id)} ${reportQuestion(r.id, 'he')}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const pinned = pins.filter(p => p.tab === 'reports' && p.sub && REPORT_TABS_REGISTRY.some(r => r.id === p.sub)).map(p => p.sub!);
  // EU-F3: until the person pins their own, eight chosen for the kind of business
  const kinds = businessKinds(useAuthStore(st => st.getCurrentWorkspace()));
  const starred = starredReports(kinds).filter(id => REPORT_TABS_REGISTRY.some(r => r.id === id));
  const select = (id: string) => {
    if (!REPORT_TABS_REGISTRY.some(r => r.id === id)) return;
    recordRecent(id);
    onSelect(id);
  };
  return <ExpandableSection
    title={<span className="flex w-full flex-wrap items-center gap-1"><span className="text-[var(--muted)]">{reportText('r.report-2', 'Report:')}</span> <span>{label(activeTab)}</span>{reportQuestion(activeTab, language) && <span className="text-xs font-normal text-[var(--muted)]">· {reportQuestion(activeTab, language)}</span>}<span className="ms-auto text-xs font-normal text-[var(--muted)]">{reportText('r.change-2', 'Change')}</span></span>}
    className="rounded-lg border border-[var(--line)] bg-[var(--surface)] text-[var(--text)]"
    bodyClassName="p-2"
  >
    <div className="space-y-3">
      <div>
        <label htmlFor="report-picker-search" className="block">{reportText('r.search-reports', 'Search reports')}</label>
        <input id="report-picker-search" value={query} onChange={e => setQuery(e.target.value)} type="search" className="input-field block min-h-11 w-full rounded border border-[var(--line)] bg-[var(--panel)] text-[var(--text)] px-3" />
      </div>
      <div>
        <label htmlFor="report-picker-select" className="block">{reportText('r.choose-report', 'Choose report')}</label>
        <select id="report-picker-select" value={filtered.some(r => r.id === activeTab) ? activeTab : ''} onChange={e => select(e.target.value)} className="input-field block min-h-11 w-full max-w-full rounded border border-[var(--line)] bg-[var(--panel)] text-[var(--text)] px-2">
          <option value="" disabled>{reportText('r.select-a-report', 'Select a report')}</option>
          {GROUP_ORDER.map(group => <optgroup key={group} label={GROUP_LABEL[group]}>
            {filtered.filter(r => (REPORT_GROUP[r.id] || 'analysis') === group).map(r => <option key={r.id} value={r.id} title={reportQuestion(r.id, language) || undefined}>{nameOf(r)}</option>)}
          </optgroup>)}
        </select>
      </div>
      {filtered.length === 0 && <p role="status">{reportText('r.no-reports-match-clear-the-search-to-see-all-rep', 'No reports match. Clear the search to see all reports.')}</p>}
      {filtered.length === 0 && query.trim() && <ClearSearchButton onClear={() => setQuery('')} />}
      {!query.trim() && pinned.length === 0 && <section aria-label={reportText('r.starred-for-your-business', 'Starred for your business')}>
        <h2 className="font-semibold">{reportText('r.starred-for-your-business', 'Starred for your business')}</h2>
        <div className="flex flex-wrap gap-2">{starred.map(id => <button type="button" key={id} onClick={() => select(id)} className="min-h-11 px-3 border border-[var(--line)] rounded text-start">{label(id)}</button>)}</div>
        <p className="text-xs text-[var(--muted)]">{reportText('r.pin-your-own-with-alt-p-on-a-report-they-replace', 'Pin your own with Alt+P on a report; they replace these.')}</p>
      </section>}
      {!query.trim() && [[t('reportPicker.pinnedReports'), pinned], [t('reportPicker.recentReports'), recent]].map(([title, ids]) => <section key={title as string} aria-label={title as string}>
        <h2 className="font-semibold">{title}</h2>
        <div className="flex flex-wrap gap-2">{(ids as string[]).length ? (ids as string[]).map(id => <button type="button" key={id} onClick={() => select(id)} className="min-h-11 px-3 border border-[var(--line)] rounded text-start">{label(id)}</button>) : <p className="text-sm">{title === t('reportPicker.pinnedReports') ? reportText('r.use-alt-p-to-pin-the-current-report', 'Use Alt+P to pin the current report.') : reportText('r.reports-selected-here-appear-here-on-this-device', 'Reports selected here appear here on this device.')}</p>}</div>
      </section>)}
      {deviceError && <p role="status">{reportText('r.the-report-opened-but-this-browser-could-not-kee', 'The report opened, but this browser could not keep a device copy of your recent reports and pins.')}</p>}
      <p className="text-sm" role={syncStatus === 'error' ? 'status' : undefined}>
        {syncStatus === 'loading' && reportText('r.your-device-copy-is-ready-loading-account-sync-f', 'Your device copy is ready; loading account sync for recent reports and pinned pages…')}
        {syncStatus === 'saving' && reportText('r.saving-recent-reports-and-pinned-pages-to-your-a', 'Saving recent reports and pinned pages to your account…')}
        {syncStatus === 'synced' && reportText('r.recent-reports-and-pinned-pages-sync-to-your-acc', 'Recent reports and pinned pages sync to your account for these books.')}
        {syncStatus === 'error' && (deviceError
          ? reportText('r.account-sync-failed-and-this-browser-could-not-k', 'Account sync failed, and this browser could not keep a device copy. Reconnect and try another change.')
          : reportText('r.saved-on-this-device-account-sync-failed-and-wil', 'Saved on this device. Account sync failed and will retry after a change or when you reconnect.'))}
        {syncStatus === 'device' && reportText('r.recent-reports-and-pinned-pages-are-saved-on-thi', 'Recent reports and pinned pages are saved on this device for these books.')}
      </p>
    </div>
  </ExpandableSection>;
}

import { BRAND } from '../../config/brand';
import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Building2 } from 'lucide-react';
import { formatCurrency, getLocalDateISO, formatDate } from '../../lib/utils';
import { customerOpenQuotes, type CustomerQuoteItem } from '../../lib/customerQuotes';
import type { Estimate } from '../../types';
import { runCommand } from '../../lib/runCommand';
import { RowTable } from '../ui/RowTable';
import { publicPagesWords } from '../../locales/areas/public-pages';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';

/**
 * Customer portal (K-27, A-49 / A-175, G-16): what a customer sees at `/c/<token>`: their invoices
 * from this business, summary totals, what is still due on each, "View and pay" for each one's own
 * page, and their open estimates and proposals with the Y-20 signing link (`/e/<signToken>`).
 */
interface PortalInvoice {
  number: string;
  date: string;
  dueDate: string;
  totalCents: number;
  dueCents: number;
  currency: string;
  paidCents?: number;
  writtenOffCents?: number;
  status: 'open' | 'overdue' | 'paid' | 'written_off';
  payPath: string;
}

type PublicPortalEstimate = Estimate & { signToken?: string };

interface PortalData {
  business: string;
  customer: string;
  customerId?: string;
  currency: string;
  owedCents: number;
  invoices: PortalInvoice[];
  estimates?: PublicPortalEstimate[];
  quotes?: Array<CustomerQuoteItem & { signToken?: string }>;
  /** EU-I2: the business left "Sent with …" on (the default) */
  poweredBy?: boolean;
}

type InvoiceFilter = 'all' | 'due' | 'paid';

const STATUS = { get open() { return publicPagesWords.t('customerPortalPage.open'); }, get overdue() { return publicPagesWords.t('customerPortalPage.overdue'); }, get paid() { return publicPagesWords.t('publicInvoicePage.paid'); }, get written_off() { return publicPagesWords.t('publicInvoicePage.writtenOff'); } } as const;
const QUOTE_STATE = { get open() { return publicPagesWords.t('customerPortalPage.open'); }, get expired() { return publicPagesWords.t('customerPortalPage.expired'); }, get signed() { return publicPagesWords.t('customerPortalPage.signed'); }, get closed() { return publicPagesWords.t('customerPortalPage.closed'); } } as const;

export default function CustomerPortalPage() {
  const t = useArea(publicPagesWords);
  const token = window.location.pathname.split('/')[2] || '';
  const [data, setData] = useState<PortalData | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<InvoiceFilter>('all');

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        // a customer's link: no session token, by design
        const body = await runCommand<PortalData>({ path: `/api/v1/invoices/public/portal/${encodeURIComponent(token)}`, token: null });
        if (!live) return;
        setData(body);
      } catch (err) {
        if (live) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => { live = false; };
  }, [token]);

  const quoteRows: Array<CustomerQuoteItem & { signToken?: string }> = useMemo(() => {
    if (!data) return [];
    if (data.quotes) return data.quotes;
    if (data.estimates && data.customerId) {
      return customerOpenQuotes(data.estimates, data.customerId, getLocalDateISO()).map(q => {
        const est = data.estimates?.find(e => e.id === q.estimateId);
        return { ...q, ...(est?.signToken ? { signToken: est.signToken } : {}) };
      });
    }
    return [];
  }, [data]);

  const filteredInvoices = useMemo(() => {
    if (!data) return [];
    if (filter === 'due') return data.invoices.filter(inv => inv.status !== 'paid' && inv.status !== 'written_off');
    if (filter === 'paid') return data.invoices.filter(inv => inv.status === 'paid');
    return data.invoices;
  }, [data, filter]);

  // The summary cards are formatted in the books' currency: never add another currency's cents to them.
  const billedInvoices = useMemo(
    () => (data ? data.invoices.filter(inv => inv.currency === data.currency) : []),
    [data],
  );
  const totalBilledCents = useMemo(
    () => billedInvoices.reduce((sum, inv) => sum + inv.totalCents, 0),
    [billedInvoices],
  );
  const totalPaidCents = useMemo(
    () => billedInvoices.reduce((sum, inv) => sum + (inv.paidCents ?? Math.max(0, inv.totalCents - inv.dueCents - (inv.writtenOffCents || 0))), 0),
    [billedInvoices],
  );
  const otherCurrencies = useMemo(
    () => (data ? [...new Set(data.invoices.map(inv => inv.currency).filter(cur => cur && cur !== data.currency))].sort((a, b) => a.localeCompare(b)) : []),
    [data],
  );

  return (
    <main className="min-h-screen bg-[var(--ink)] text-[var(--text)] p-4 md:p-10">
      <div className="max-w-3xl mx-auto space-y-6">
        {error ? (
          <div role="alert" className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-6 flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-[var(--neg)] shrink-0" aria-hidden="true" />
            <div>
              <h1 className="text-lg font-bold">{t('customerPortalPage.yourInvoices')}</h1>
              <p className="text-sm text-[var(--muted)] mt-1">{error}</p>
            </div>
          </div>
        ) : !data ? (
          <p role="status" className="text-sm text-[var(--muted)]">{t('customerPortalPage.loadingYourInvoices')}</p>
        ) : (
          <>
            <header className="space-y-1">
              <p className="text-sm text-[var(--muted)] flex items-center gap-2"><Building2 className="w-4 h-4" aria-hidden="true" /> <bdi>{data.business}</bdi></p>
              <h1 className="text-2xl font-bold">{fillNodes(t('customerPortalPage.invoices'), { customer: <bdi>{data.customer}</bdi> })}</h1>
              <p className="text-sm">
                {data.owedCents > 0 ? <>{fillNodes(t('customerPortalPage.stillPay'), { amount: <strong>{formatCurrency(data.owedCents, data.currency)}</strong> })}</> : t('customerPortalPage.nothingPayMomentThankYou')}
              </p>
            </header>

            <section aria-label={t('customerPortalPage.accountSummary')} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
                <div className="text-xs text-[var(--muted)]">{t('customerPortalPage.stillPay2')}</div>
                <div className="text-lg font-bold tabular-nums mt-1">{formatCurrency(data.owedCents, data.currency)}</div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
                <div className="text-xs text-[var(--muted)]">{t('customerPortalPage.paidLast12Months')}</div>
                <div className="text-lg font-bold tabular-nums mt-1">{formatCurrency(totalPaidCents, data.currency)}</div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
                <div className="text-xs text-[var(--muted)]">{t('customerPortalPage.totalBilled')}</div>
                <div className="text-lg font-bold tabular-nums mt-1">{formatCurrency(totalBilledCents, data.currency)}</div>
              </div>
            </section>
            {otherCurrencies.length > 0 && (
              <p className="text-xs text-[var(--muted)]">{t('customerPortalPage.otherCurrenciesNotIncluded', { currency: data.currency, currencies: otherCurrencies.join(', ') })}</p>
            )}

            {data.invoices.length > 0 && (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('customerPortalPage.filterInvoices')}>
                {([
                  ['all', t('customerPortalPage.all', { count: data.invoices.length })],
                  ['due', t('customerPortalPage.pay', { count: data.invoices.filter(i => i.status !== 'paid' && i.status !== 'written_off').length })],
                  ['paid', t('customerPortalPage.paid', { count: data.invoices.filter(i => i.status === 'paid').length })],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFilter(key)}
                    aria-pressed={filter === key}
                    className="option-state btn-tonal min-h-11 px-3 text-xs font-medium"
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            {filteredInvoices.length === 0 ? (
              <p className="text-sm text-[var(--muted)]">{t('customerPortalPage.noInvoicesMatchFilter')}</p>
            ) : (
              <div className="relative overflow-x-auto rounded-2xl border border-[var(--line)] bg-[var(--surface)]" role="region" aria-label={t('customerPortalPage.yourInvoices')} tabIndex={0}>{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
                <RowTable
caption={<>{t('customerPortalPage.invoicesFrom', { business: data.business, customer: data.customer })}</>}
captionClassName={"sr-only"}
tableClassName={"w-full text-sm"}
headRowClassName={''}
headerRowClassName={"text-left text-xs text-[var(--muted)]"}
bodyClassName={''}
rows={filteredInvoices}
rowKey={inv => `${inv.number}-${inv.date}`}
rowHeaderClassName={'font-normal text-start'}
rowClassName={"border-t border-[var(--line)]"}
columns={[
{ header: t('freeInvoiceMaker.invoice'), headClassName: "p-3", className: "p-3 font-semibold", cell: inv => (<bdi>{inv.number}</bdi>) },
{ header: t('freeInvoiceMaker.date'), headClassName: "p-3", className: "p-3 tabular-nums", cell: inv => (formatDate(inv.date)) },
{ header: t('freeInvoiceMaker.due'), headClassName: "p-3", className: "p-3 tabular-nums", cell: inv => (formatDate(inv.dueDate)) },
{ header: t('freeInvoiceMaker.total'), headClassName: "p-3 text-right", className: "p-3 text-right tabular-nums", cell: inv => (formatCurrency(inv.totalCents, inv.currency)) },
{ header: t('customerPortalPage.stillDue'), headClassName: "p-3 text-right", className: "p-3 text-right tabular-nums", cell: inv => (formatCurrency(inv.dueCents, inv.currency)) },
{ header: t('customerPortalPage.status'), headClassName: "p-3", cellProps: inv => ({ "className": `p-3 ${inv.status === 'overdue' ? 'text-[var(--neg)] font-semibold' : inv.status === 'paid' || inv.status === 'written_off' ? 'text-[var(--muted)]' : ''}` }), cell: inv => (STATUS[inv.status]) },
{ header: <span className="sr-only">{t('customerPortalPage.open')}</span>, headClassName: "p-3", className: "p-3", cell: inv => (inv.payPath && (
                            <a href={inv.payPath} className="font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance single-link whitespace-nowrap">
                              {inv.status === 'paid' || inv.status === 'written_off' ? t('customerPortalPage.view') : t('customerPortalPage.viewPay')}<span className="sr-only"> {t('customerPortalPage.invoice', { number: inv.number })}</span>
                            </a>
                          )) }
]}
/>
              </div>
            )}
            <p className="text-xs text-[var(--muted)]">{t('customerPortalPage.paidInvoicesFromLast12')}</p>
            {quoteRows.length > 0 && (
              <section aria-label={t('customerPortalPage.quotesProposals')} className="space-y-2 pt-2">
                <h2 className="text-lg font-bold">{t('customerPortalPage.estimatesProposals')}</h2>
                <div className="relative overflow-x-auto rounded-2xl border border-[var(--line)] bg-[var(--surface)]" role="region" aria-label={t('customerPortalPage.quotesProposals')} tabIndex={0}>{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
                  <RowTable
                    rowHeaderColumn={false}
                    rowClassName="border-t border-[var(--line)]"
                    caption={(<>{t('customerPortalPage.quotesProposals2', { customer: data.customer })}</>)}
                    rows={quoteRows}
                    rowKey={q => q.estimateId}
                    tableClassName="w-full text-sm"
                    headRowClassName="text-left text-xs text-[var(--muted)]"
                    bodyClassName=""
                    columns={[
                      { header: t('customerPortalPage.quote'), className: "p-3 font-semibold", headClassName: "p-3", cell: (q) => (<><bdi>{q.number}</bdi>{q.versionLabel ? <div className="text-xs font-normal text-[var(--muted)]"><bdi>{t('customerPortalPage.latestShown', { versionLabel: q.versionLabel })}</bdi></div> : null}</>) },
                      { header: t('customerPortalPage.title'), className: "p-3", headClassName: "p-3", cell: (q) => <bdi>{q.title}</bdi> },
                      { header: t('customerPortalPage.validUntil'), className: "p-3 tabular-nums", headClassName: "p-3", cell: (q) => formatDate(q.expiryDate) || '—' },
                      { header: t('freeInvoiceMaker.amount'), align: 'right', className: "p-3 tabular-nums", headClassName: "p-3", cell: (q) => formatCurrency(q.amountCents, q.currency || data.currency) },
                      { header: t('customerPortalPage.status'), className: "p-3", headClassName: "p-3", cell: (q) => QUOTE_STATE[q.state] },
                      { header: <span className="sr-only">{t('customerPortalPage.accept')}</span>, className: "p-3", headClassName: "p-3", cell: (q) => q.canAccept && q.signToken && (
                              <a href={`/e/${encodeURIComponent(q.signToken)}`} className="font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance single-link whitespace-nowrap">
                                {t('customerPortalPage.reviewAccept')}<span className="sr-only"> {t('customerPortalPage.quote2', { number: q.number })}</span>
                              </a>
                            ) },
                    ]}
                  />
                </div>
              </section>
            )}
          </>
        )}
        {data && data.poweredBy !== false && (
          <p className="pt-6 text-center text-xs text-[var(--muted)]">{fillNodes(t('customerPortalPage.sent'), { link: <a href={`https://${BRAND.domain}`} target="_blank" rel="noopener noreferrer" className="underline">{BRAND.name}</a> })}</p>
        )}
      </div>
    </main>
  );
}

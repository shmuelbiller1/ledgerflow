import { RowTable } from '../ui/RowTable';
import { useKeptState } from '../../hooks/useKeptState';
import { STATEMENT_CONTACT, STATEMENT_SIDE } from '../../lib/keptLists';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import React, { useState, useMemo } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { formatCurrency, getLocalDateISO, workspaceYearMonth, formatDate } from '../../lib/utils';
import { computeStatement } from '../../server/reports/computeReports';
import { FileText, Printer, Eye, Download } from 'lucide-react';
import PdfPreviewModal from '../ui/PdfPreviewModal';
import { printElementById } from '../../lib/printRoot';
import { downloadDocumentPdf } from '../../services/documentDownloads';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import type { Bill, CreditNote, Customer, Invoice, Payment, VendorCredit } from '../../types';
import { convertStatementDocuments } from '../../areas/reports/domain/statementCurrency';
import { Labelled } from '../ui/Labelled';
import { resolveStatementScope } from '../../lib/statementScope';
import {
  creditSourceDocumentId,
  entityStatementNote,
  scopeStatementDocuments,
  statementEntityChoices,
  statementEntityDimension,
  UNLABELLED_ENTITY,
} from '../../lib/statementByEntity';
import EmailStatementsButton from '../sales/EmailStatementsButton';
import { useReportText, fill } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { CappedCollectionsNote } from '../common/LoadedEntriesOnlyNote';
import { useBookCurrency } from '../../hooks/useBookCurrency';

interface StatementViewProps {
  startDate?: string;
  endDate?: string;
  /** Reports already supplies the page h1; a standalone statement supplies its own. */
  embedded?: boolean;
}

export default function StatementView({ startDate: pageStartDate, endDate: pageEndDate, embedded = false }: StatementViewProps = {}) {
  const reportText = useReportText();
  const t = useArea(reportingWords);
  const Heading = embedded ? 'h2' : 'h1';
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const customers = useLedgerStore(s => s.customers);
  const vendors = useLedgerStore(s => s.vendors);
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const payments = useLedgerStore(s => s.payments);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const vendorCredits = useLedgerStore(s => s.vendorCredits);
  const { loading: collectionsLoading } = useLedgerCollections('bills', 'creditNotes', 'customers', 'invoices', 'payments', 'vendorCredits', 'vendors');

  const [type, setType] = useKeptState<'customer' | 'vendor'>(STATEMENT_SIDE, 'customer');
  /** A-72: which entity label the statement is for ('' = the whole account). */
  const [entity, setEntity] = useState<string>('');
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  // C-78: the same entity dimension the server statement, the PDF and e-mailed statements read
  const entityDimensionId = statementEntityDimension(workspace);
  const [contactId, setContactId] = useKeptState(STATEMENT_CONTACT, '');
  const [startDate, setStartDate] = usePageSyncedState(JSON.stringify([pageStartDate, pageEndDate]), pageStartDate || undefined, `${workspaceYearMonth().year}-01-01`);
  const [endDate, setEndDate] = usePageSyncedState(JSON.stringify([pageStartDate, pageEndDate]), pageEndDate || undefined, getLocalDateISO());
  // Follow the Reports page period when it gives one
  // AUD-01: the period the server JSON and the PDF use too — an empty field is the default, a backwards one is refused
  const resolved = resolveStatementScope({ startDate, endDate }, getLocalDateISO());
  const scope = 'scope' in resolved ? resolved.scope : null;

  // Default to first contact
  const selectedContact = useMemo(() => {
    if (type === 'customer') {
      return customers.find(c => c.id === contactId) || customers[0] || null;
    } else {
      return vendors.find(v => v.id === contactId) || vendors[0] || null;
    }
  }, [type, contactId, customers, vendors]);

  const contacts = type === 'customer' ? customers : vendors;
  /** SF-38: after the lists have loaded, no contacts of this side means there is no statement to pick. */
  const noContactsYet = !collectionsLoading && contacts.length === 0;

  const scopeStart = scope?.startDate;
  const scopeEnd = scope?.endDate;
  // A-72: this contact's own documents, then the chosen entity label: the statement rows come from
  // the same computeStatement, so opening balance and running balance stay one implementation.
  const contactDocuments = useMemo((): {
    invoices: Invoice[];
    bills: Bill[];
    credits: Array<CreditNote | VendorCredit>;
    payments: Payment[];
  } => {
    const contactId = selectedContact?.id || '';
    return {
      invoices: invoices.filter(inv => inv.customerId === contactId),
      bills: bills.filter(bill => bill.vendorId === contactId),
      credits: type === 'customer'
        ? creditNotes.filter(cn => cn.customerId === contactId)
        : vendorCredits.filter(vc => vc.vendorId === contactId),
      payments: payments.filter(pay => pay.contactId === contactId),
    };
  }, [selectedContact?.id, invoices, bills, creditNotes, vendorCredits, payments, type]);

  /** The labels this contact's documents actually use, plus documents that carry none (the server accepts the same). */
  const entityChoices = useMemo(
    () => statementEntityChoices([...contactDocuments.invoices, ...contactDocuments.bills, ...contactDocuments.credits], entityDimensionId),
    [contactDocuments, entityDimensionId],
  );

  // A label that the newly chosen contact does not use falls back to the whole account, so a stale
  // choice can never show one contact's figures under another's name.
  const activeEntity = entity && entityChoices.includes(entity) ? entity : '';

  // #1293 audit S1: what the statement leaves out is stated in the same currency computeStatement uses (#1300 audit S1)
  const homeCurrency = useBookCurrency();
  // F-4: a customer with its own currency gets the statement in that currency, converted at each
  // document's own date; a missing rate keeps the whole statement in the books' currency.
  const rateSources = useMemo(
    () => [...invoices, ...bills, ...payments, ...creditNotes, ...vendorCredits].map(doc => ({
      currency: doc.currency,
      exchangeRate: (doc as { exchangeRate?: number }).exchangeRate,
      date: doc.date,
    })),
    [invoices, bills, payments, creditNotes, vendorCredits],
  );
  const customerCurrency = type === 'customer' ? (selectedContact as Customer | null)?.currency : undefined;
  const converted = useMemo(
    () => convertStatementDocuments(contactDocuments, { homeCurrency, customerCurrency, rateSources }),
    [contactDocuments, homeCurrency, customerCurrency, rateSources],
  );
  const statementCurrency = converted.ok ? converted.currency : homeCurrency;
  const scoped = useMemo(() => {
    const statementDocuments = converted.ok
      ? { invoices: converted.invoices, bills: converted.bills, payments: converted.payments, credits: converted.credits }
      : contactDocuments;
    // a credit note carries no labels of its own: it belongs to the invoice or bill it credits
    return scopeStatementDocuments(statementDocuments, activeEntity, entityDimensionId, { creditSourceId: creditSourceDocumentId, homeCurrency: statementCurrency, startDate: scopeStart || undefined, endDate: scopeEnd || undefined, direction: type === 'customer' ? 'received' : 'made' });
  }, [converted, contactDocuments, activeEntity, entityDimensionId, statementCurrency, scopeStart, scopeEnd, type]);

  // C-78: the PDF, its preview and the e-mail carry the period and the entity on screen, so they show its figures
  const pdfScope = scope ? { ...scope, ...(activeEntity ? { entity: activeEntity } : {}) } : null;

  const statementData = useMemo(() => {
    if (!selectedContact || !scopeStart || !scopeEnd) return null;
    return computeStatement(
      selectedContact,
      scoped.invoices,
      scoped.bills,
      scoped.payments,
      scopeStart,
      scopeEnd,
      type,
      scoped.credits,
      statementCurrency
    );
  }, [selectedContact, scoped, scopeStart, scopeEnd, type, statementCurrency]);

  // H-7/AI #10: print the statement sheet, not the application shell around it. Until this change
  // the statement had no print root, so `window.print()` produced the sidebar, the header, the
  // on-screen filters and the statement — while the sheet itself carried `print:hidden` markers.
  const handlePrint = () => {
    if (embedded) window.print();
    else printElementById('statement-sheet');
  };

  return (
    <div className="w-full min-w-0 p-4 sm:p-6 space-y-6 max-w-5xl mx-auto">
      {/* Header Controls */}
      <div data-print-hide className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--line)] pb-4 print:hidden">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-[var(--brass)]/10 text-[var(--brass-text)] dark:text-[var(--brass-text)]">
            <FileText className="w-6 h-6" />
          </div>
          <div>
            <Heading className="text-xl font-bold text-[var(--text)]">{reportText('r.account-statement', 'Account Statement')}</Heading>
            <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)]">
              {reportText('r.customer-and-vendor-itemized-account-balance-tra', 'Customer and Vendor itemized account balance & transaction statements')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedContact && pdfScope && (
            <>
              {/* C-78: the server PDF is scoped to the entity chosen here, as the screen is */}
              <button
                onClick={() => setIsPreviewOpen(true)}
                className="inline-flex items-center gap-2 min-h-11 px-3.5 py-2 text-xs font-semibold bg-[var(--brass-soft)] text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:bg-[var(--brass-soft)] rounded-lg transition-colors border border-[var(--brass-line)] disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Eye className="w-4 h-4" />
                {reportText('r.preview-pdf', 'Preview PDF')}
              </button>
              <button
                onClick={() => downloadDocumentPdf('statement', selectedContact.id, currentWorkspaceId || 'default', `statement_${selectedContact.name || selectedContact.id}.pdf`, pdfScope)}
                aria-label={fill(reportText('r.download-statement-pdf-for', 'Download PDF: Account Statement for {name}'), { name: selectedContact.name || selectedContact.id })}
                className="inline-flex items-center gap-2 min-h-11 px-3.5 py-2 text-xs font-semibold bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Download className="w-4 h-4" />
                {reportText('r.download-pdf', 'Download PDF')}
              </button>
              {type === 'customer' && (
                <EmailStatementsButton
                  scope={{ customerIds: [selectedContact.id], ...pdfScope }}
                  label={reportText('r.email-statement', 'Email statement')}
                  confirmText={reportText('r.email-this-statement-confirm', 'Email this statement (this period and entity) to the customer?')}
                  className="inline-flex items-center gap-2 min-h-11 px-3.5 py-2 text-xs font-semibold border border-[var(--line)] text-[var(--text)] hover:border-[var(--brass-line)] rounded-lg transition-colors disabled:opacity-50"
                />
              )}
            </>
          )}
          <button
            onClick={handlePrint}
            className="inline-flex items-center gap-2 min-h-11 px-3.5 py-2 text-xs font-semibold bg-[var(--contrast-bg)] hover:brightness-95 dark:bg-[var(--contrast-bg)] hover:brightness-95 text-[var(--contrast-fg)] dark:text-[var(--contrast-fg)] rounded-lg transition-colors"
          >
            <Printer className="w-4 h-4" />
            {reportText('r.print-statement', 'Print Statement')}
          </button>
        </div>
      </div>

      {/* Filter Options */}
      <div data-print-hide className="flex flex-wrap items-center gap-4 p-4 bg-[var(--surface)]/60 rounded-xl border border-[var(--line)] print:hidden">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[var(--elevated)] dark:bg-[var(--surface)] rounded-lg">
          <button
            type="button"
            aria-pressed={type === 'customer'}
            onClick={() => {
              setType('customer');
              setContactId('');
            }}
            className={`option-state min-h-11 px-3 py-1 text-xs font-semibold rounded-md ${type === 'customer' ? 'shadow-xs' : 'text-[var(--muted)]'}`}
          >
            {reportText('r.customer-statement', 'Customer Statement')}
          </button>
          <button
            type="button"
            aria-pressed={type === 'vendor'}
            onClick={() => {
              setType('vendor');
              setContactId('');
            }}
            className={`option-state min-h-11 px-3 py-1 text-xs font-semibold rounded-md ${type === 'vendor' ? 'shadow-xs' : 'text-[var(--muted)]'}`}
          >
            {reportText('r.vendor-statement', 'Vendor Statement')}
          </button>
        </div>

        {!noContactsYet && (
          <div className="min-w-0 max-w-full">
            <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase mb-1" label={<>{reportText('r.select', 'Select')} {type === 'customer' ? reportText('r.customer', 'Customer') : reportText('r.vendor', 'Vendor')}</>}>
              <select
                value={selectedContact?.id || ''}
                onChange={e => setContactId(e.target.value)}
                className="input-field px-3 py-1.5 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)] min-w-[200px] max-w-full"
              >
                {type === 'customer' ? (
                  customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)
                ) : (
                  vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)
                )}
              </select>
            </Labelled>
          </div>
        )}

        {entityChoices.length > 0 && (
          <div className="min-w-0 max-w-full">
            {/* A-72: one entity label of this contact's documents, or the whole account */}
            <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase mb-1" label={reportText('r.entity-label', 'Entity label')}>
              <select
                value={activeEntity}
                onChange={e => setEntity(e.target.value)}
                aria-describedby="statement-entity-note"
                aria-label={reportText('r.entity-label-for-this-statement', 'Entity label for this statement')}
                className="input-field px-3 py-1.5 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)] min-w-[160px] max-w-full"
              >
                <option value="">{reportText('r.all-entities-whole-account', 'All entities (whole account)')}</option>
                {entityChoices.map(choice => (
                  <option key={choice} value={choice}>{choice === UNLABELLED_ENTITY ? t('statementView.noEntityLabel') : choice}</option>
                ))}
              </select>
            </Labelled>
          </div>
        )}

        <div>
          <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase mb-1" label={reportText('r.from', 'From')}>
            <input
              type="date"
              value={startDate}
              onChange={e => setStartDate(e.target.value)}
              className="input-field px-3 py-1.5 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
            />
          </Labelled>
        </div>

        <div>
          <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase mb-1" label={reportText('r.to', 'To')}>
            <input
              type="date"
              value={endDate}
              onChange={e => setEndDate(e.target.value)}
              className="input-field px-3 py-1.5 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
            />
          </Labelled>
        </div>
      </div>

      {'error' in resolved && <p role="status" className="text-xs text-[var(--warn)] dark:text-[var(--warn)] print:hidden">{resolved.error}.</p>}

      {activeEntity && !('error' in resolved) && (
        <p id="statement-entity-note" data-testid="statement-entity-note" className="text-xs text-[var(--muted)] border border-[var(--line)] rounded-lg p-3 print:hidden">
          {entityStatementNote({
            entity: activeEntity,
            paymentsWithoutScope: scoped.paymentsWithoutScope,
            paymentsWithoutScopeCents: scoped.paymentsWithoutScopeCents,
            formattedMissing: scoped.paymentsWithoutScopeCents ? formatCurrency(scoped.paymentsWithoutScopeCents, statementCurrency) : undefined,
            allocatedElsewhereCents: scoped.allocatedElsewhereCents,
            formattedElsewhere: scoped.allocatedElsewhereCents ? formatCurrency(scoped.allocatedElsewhereCents, statementCurrency) : undefined,
            unappliedCents: scoped.unappliedCents,
            formattedUnapplied: scoped.unappliedCents ? formatCurrency(scoped.unappliedCents, statementCurrency) : undefined,
            mixedLabelDocuments: scoped.mixedLabelDocuments,
          })}
        </p>
      )}

      {/* R-8: the statement is built from the document lists loaded in this browser; when one of
          them is capped the figures cover what is loaded, and the statement says so. */}
      <CappedCollectionsNote
        testId="statement-capped"
        keys={['invoices', 'bills', 'payments', 'creditNotes', 'vendorCredits']}
        what={reportText('r.this-statement', 'this statement')}
      />

      {/* Printable Statement Canvas */}
      {'error' in resolved ? null : noContactsYet ? (
        <div role="status" className="p-12 text-center text-sm text-[var(--muted)]">
          {type === 'customer'
            ? reportText('r.no-customers-yet-add-one-in-sales-customers', 'No customers yet. Add a customer under Sales → Customers.')
            : reportText('r.no-vendors-yet-add-one-in-purchases-vendors', 'No vendors yet. Add a vendor under Purchases → Vendors.')}
        </div>
      ) : !statementData || !selectedContact ? (
        <div className="p-12 text-center text-sm text-[var(--muted)]">
          {reportText('r.please-select-a', 'Please select a')} {type === 'customer' ? reportText('r.customer-2', 'customer') : reportText('r.vendor-2', 'vendor')} {reportText('r.to-view-statement', 'to view statement.')}
        </div>
      ) : (
        <div id="statement-sheet" data-print-root={embedded ? undefined : ''} className="bg-[var(--panel)] border border-[var(--line)] rounded-xl p-4 sm:p-8 space-y-6 sm:space-y-8 shadow-sm">
          {/* Statement Header Card */}
          <div className="flex flex-col gap-3 sm:flex-row sm:justify-between sm:items-start border-b border-[var(--line)] pb-6">
            <div>
              <h2 className="text-2xl font-black text-[var(--text)] tracking-tight">{reportText('r.statement-of-account', 'STATEMENT OF ACCOUNT')}</h2>
              <p className="text-xs text-[var(--muted)] mt-1">{reportText('r.period-2', 'Period:')} {formatDate(statementData.startDate)} {reportText('r.to-2', 'to')} {formatDate(statementData.endDate)}</p>
              {converted.ok && converted.currency !== homeCurrency && (
                <p data-testid="statement-currency" className="text-xs text-[var(--muted)] mt-1">
                  {t('statementView.customerCurrencyNote', { currency: converted.currency })}
                </p>
              )}
              {!converted.ok && (
                <p data-testid="statement-currency-note" role="status" className="text-xs text-[var(--warn)] dark:text-[var(--warn)] mt-1">
                  {t('statementView.customerCurrencyFallback', { currency: converted.requestedCurrency, date: converted.missingRates[0]?.date || '', bookCurrency: homeCurrency })}
                </p>
              )}
              {activeEntity && (
                <p className="text-xs text-[var(--muted)] mt-1">
                  {reportText('r.entity', 'Entity:')} {activeEntity} {reportText('r.this-statement-covers-this-entity-only-not-the-w', '— this statement covers this entity only, not the whole account.')}
                </p>
              )}
            </div>
            <div className="text-left sm:text-right text-xs space-y-1">
              <div className="font-bold text-[var(--text)]">{selectedContact.name}</div>
              {selectedContact.email && <div className="text-[var(--muted)]">{selectedContact.email}</div>}
            </div>
          </div>

          {/* Statement Overview Cards */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
            <div className="p-4 rounded-xl bg-[var(--surface)]/50 border border-[var(--line)]">
              <span className="text-xs text-[var(--muted)] uppercase font-semibold">{reportText('r.opening-balance', 'Opening Balance')}</span>
              <div className="text-lg font-bold font-mono text-[var(--text)] mt-1">
                {formatCurrency(statementData.openingBalanceCents, statementCurrency)}
              </div>
            </div>

            <div className="p-4 rounded-xl bg-[var(--surface)]/50 border border-[var(--line)]">
              <span className="text-xs text-[var(--muted)] uppercase font-semibold">{reportText('r.total-period-billed', 'Total Period Billed')}</span>
              <div className="text-lg font-bold font-mono text-[var(--brass-text)] dark:text-[var(--brass-text)] mt-1">
                {formatCurrency(statementData.entries.reduce((sum, e) => sum + (e.debitCents || 0), 0), statementCurrency)}
              </div>
            </div>

            <div className="p-4 rounded-xl bg-[var(--brass)]/10 border border-[var(--brass-line)]/20">
              <span className="text-xs text-[var(--brass-text)] dark:text-[var(--brass-text)] uppercase font-bold">{reportText('r.ending-outstanding-balance', 'Ending Outstanding Balance')}</span>
              <div className="text-xl font-bold font-mono text-[var(--brass-text)] dark:text-[var(--brass-text)] mt-1">
                {formatCurrency(statementData.endingBalanceCents, statementCurrency)}
              </div>
            </div>
          </div>

          {/* Activity Table */}
          {/* A phone scrolls this table sideways, so the scrolling area must be reachable by keyboard. */}
          <div role="region" aria-label={reportText('r.statement-activity', 'Statement activity')} tabIndex={0} className="border border-[var(--line)] rounded-lg overflow-x-auto">{/* NOSONAR: the scroll box is focusable so keyboard users can pan the wide table on a phone */}
            <a href="#statement-activity-end" className="sr-only focus:not-sr-only focus:block focus:p-2 focus:underline">{reportText('r.skip-to-the-end-of-the-statement-rows', 'Skip to the end of the statement rows')}</a>
            <RowTable
caption={reportText('r.account-statement-2', 'Account statement')}
captionClassName={"sr-only"}
tableClassName={"w-full text-left text-xs"}
headRowClassName={''}
headerRowClassName={"bg-[var(--elevated)] text-[var(--muted)] uppercase text-xs font-bold"}
bodyClassName={"divide-y divide-[var(--line)] font-mono"}
rows={statementData.entries}
rowKey={entry => JSON.stringify([entry.type, entry.id])}
rowHeaderColumn={false}
rowClassName={"hover:bg-[var(--elevated)]/30"}
bodyStart={<tr className="bg-[var(--surface)]/50 dark:bg-[var(--surface)]/30 font-semibold">
                  <td className="py-2.5 px-4 text-[var(--muted)]">{formatDate(statementData.startDate)}</td>
                  <td className="py-2.5 px-4 font-sans italic text-[var(--muted)]" colSpan={4}>{reportText('r.opening-balance-brought-forward', 'Opening Balance Brought Forward')}</td>
                  <td className="py-2.5 px-4 text-right font-bold text-[var(--text)]">
                    {formatCurrency(statementData.openingBalanceCents, statementCurrency)}
                  </td>
                </tr>}
columns={[
{ header: reportText('r.date-2', 'Date'), headClassName: "py-3 px-4", className: "py-2.5 px-4 text-[var(--muted)]", cell: entry => formatDate(entry.date) },
{ header: reportText('r.transaction-type', 'Transaction Type'), headClassName: "py-3 px-4", className: "py-2.5 px-4 font-sans font-medium text-[var(--text)]", cell: entry => (entry.type) },
{ header: reportText('r.reference-no', 'Reference / #'), headClassName: "py-3 px-4", className: "py-2.5 px-4 text-[var(--muted)]", cell: entry => (<>#{entry.reference}</>) },
{ header: reportText('r.amount-billed', 'Amount Billed'), headClassName: "py-3 px-4 text-right", className: "py-2.5 px-4 text-right text-[var(--text)]", cell: entry => (entry.debitCents > 0 ? formatCurrency(entry.debitCents, statementCurrency) : '-') },
{ header: reportText('r.amount-paid', 'Amount Paid'), headClassName: "py-3 px-4 text-right", className: "py-2.5 px-4 text-right text-[var(--pos)] dark:text-[var(--pos)]", cell: entry => (entry.creditCents > 0 ? formatCurrency(entry.creditCents, statementCurrency) : '-') },
{ header: reportText('r.running-balance', 'Running Balance'), headClassName: "py-3 px-4 text-right", className: "py-2.5 px-4 text-right font-bold text-[var(--text)]", cell: entry => (formatCurrency(entry.runningBalanceCents, statementCurrency)) }
]}
/>
          </div>
          <span id="statement-activity-end" tabIndex={-1} className="block h-0" />
        </div>
      )}

      {isPreviewOpen && selectedContact && pdfScope && (
        <PdfPreviewModal
          isOpen={isPreviewOpen}
          onClose={() => setIsPreviewOpen(false)}
          title={fill(reportText('r.account-statement-for', 'Account Statement - {name}'), { name: selectedContact.name || selectedContact.id })}
          documentType="statement"
          documentId={selectedContact.id}
          workspaceId={currentWorkspaceId || 'default'}
          filename={`statement_${selectedContact.name || selectedContact.id}.pdf`}
          period={pdfScope}
        />
      )}
    </div>
  );
}

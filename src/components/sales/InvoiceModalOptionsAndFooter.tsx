import { AccountChoice } from '../ui/AccountChoice';
import React from 'react';
import { Download, Eye, Save } from 'lucide-react';
import DocumentMoreOptions from '../common/DocumentMoreOptions';
import AttachmentsPanel from '../common/AttachmentsPanel';
import StagedAttachmentsField from '../common/StagedAttachmentsField';
import AsyncButton from '../ui/AsyncButton';
import ExchangeRateInput from '../common/ExchangeRateInput';
import { hasInvoiceOptions } from '../../lib/documentOptions';
import { calculateDueDate, isFixedTerm, termOptions } from '../../lib/paymentTerms';
import { TruthEngine } from '../../modules/integrity/TruthEngine';
import { unappliedPayments } from '../../lib/advancePayments';
import { HELD_BACK_DAY, heldBackDay } from '../../areas/sales/domain/heldBack';
import { amountStep, formatCurrency, minorToMajor } from '../../lib/utils';
import { TAX_TREATMENTS, type TaxCode } from '../../areas/tax/domain/taxCodes';
import { downloadDocumentPdf } from '../../services/documentDownloads';
import type { ChartAccount, Invoice } from '../../types';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { salesWords } from '../../locales/areas/sales';
import { isProvisionalInvoiceNumber } from '../../services/documentNumbers';
import { useArea } from '../../locales/useArea';
import { stateWord } from '../../lib/stateWord';

interface InvoiceMoreOptionsSectionProps {
  initialId?: string;
  invoice: Partial<Invoice>;
  setInvoice: React.Dispatch<React.SetStateAction<Partial<Invoice>>>;
  workspaceCurrency: string;
  currency: string;
  currencyChoices: string[];
  /** the person chose a currency themselves */
  onCurrencyPicked: (currency: string) => void;
  /** the rate on the invoice; undefined while a foreign invoice has none */
  rateShown: number | undefined;
  onRate: (rate: number | undefined) => void;
  /** whose default the currency is, and changing it (CurrencyDefaultNote) */
  currencyNote: React.ReactNode;
  paymentTermDays?: number[];
  setTermsInherited: (v: boolean) => void;
  setDueDateEdited: (v: boolean) => void;
  rateNote: string | null;
  memo: string;
  setMemo: (v: string) => void;
  terms: string;
  setTerms: (v: string) => void;
  emailSubject: string;
  setEmailSubject: (v: string) => void;
  isGuest: boolean;
  attachments: File[];
  setAttachments: React.Dispatch<React.SetStateAction<File[]>>;
  handleFileUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  fieldErrors: Record<string, string>;
  fieldError: (id: string) => React.ReactNode;
}

export function InvoiceMoreOptionsSection({
  initialId,
  invoice,
  setInvoice,
  workspaceCurrency,
  currency,
  currencyChoices,
  onCurrencyPicked,
  rateShown,
  onRate,
  currencyNote,
  paymentTermDays,
  setTermsInherited,
  setDueDateEdited,
  rateNote,
  memo,
  setMemo,
  terms,
  setTerms,
  emailSubject,
  setEmailSubject,
  isGuest,
  attachments,
  setAttachments,
  handleFileUpload: _handleFileUpload,
  fieldErrors,
  fieldError,
}: InvoiceMoreOptionsSectionProps) {
  const words = useArea(salesWords);
  useLedgerCollections('invoices', 'payments');
  const others = useLedgerStore(state => state.invoices);
  // money of this customer that still waits as a payment: typed here as well, it would leave Customer Deposits twice
  const received = useLedgerStore(state => state.payments);
  const waitingCents = unappliedPayments(received || [], invoice.customerId || '', 'received')
    .filter(p => (p.currency || workspaceCurrency) === currency).reduce((sum, p) => sum + (Number(p.unappliedCents) || 0), 0);
  const written = String(invoice.number || '').trim().toLowerCase();
  // a note and not a refusal: some businesses do write one number twice
  const numberTaken = Boolean(written) && others.some(other => other.id !== initialId && String(other.number || '').trim().toLowerCase() === written);
  return (
    <DocumentMoreOptions kind="invoice" documentKey={initialId || 'new'} hasValues={hasInvoiceOptions(invoice, workspaceCurrency, { memo, terms, emailSubject, attachments: attachments.length }) || Boolean(fieldErrors['inv-number'])}>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <label htmlFor="inv-number" className="micro-label">{words('invoiceModalOptionsAndFooter.invoiceNumber')}</label>
          <input id="inv-number" aria-invalid={Boolean(fieldErrors['inv-number'])} aria-describedby={fieldErrors['inv-number'] ? 'inv-number-error' : numberTaken ? 'inv-number-taken' : undefined}
            type="text"
            required
            value={invoice.number}
            onChange={(e) => setInvoice({ ...invoice, number: e.target.value })}
            className="input-field w-full px-5 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-mono font-bold"
          />{fieldError('inv-number')}
          {!initialId && isProvisionalInvoiceNumber(invoice.number) && <p className="text-xs text-[var(--muted)]">{words('invoiceModalOptionsAndFooter.numberAssignedOnSave')}</p>}
          {numberTaken && <p id="inv-number-taken" role="status" className="text-xs text-[var(--muted)]">{words('invoiceModalOptionsAndFooter.numberTaken')}</p>}
        </div>
        <div className="space-y-2">
          <label htmlFor="inv-status" className="micro-label">{words('invoiceModalOptionsAndFooter.status')}</label>
          <select id="inv-status" aria-invalid={Boolean(fieldErrors['inv-status'])} aria-describedby={fieldErrors['inv-status'] ? 'inv-status-error' : undefined}
            value={invoice.status}
            disabled={['paid', 'partially_paid', 'written_off'].includes(String(invoice.status)) || Number(invoice.writtenOffCents) > 0}
            onChange={(e) => setInvoice({ ...invoice, status: e.target.value as Invoice['status'] })}
            className="input-field w-full px-5 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
          >
            <option value="pending">{words('invoiceModalOptionsAndFooter.pending')}</option>
            <option value="sent">{words('invoiceEmailDialog.sent')}</option>
            {invoice.status === 'paid' && <option value="paid" disabled>{words('invoiceModalOptionsAndFooter.paidRecordedPayment')}</option>}
            {invoice.status === 'partially_paid' && <option value="partially_paid" disabled>{stateWord('partially_paid')}</option>}
            {String(invoice.status) === 'written_off' && <option value="written_off" disabled>{stateWord('written_off')}</option>}
            <option value="overdue">{words('invoiceModalOptionsAndFooter.overdue')}</option>
          </select>{fieldError('inv-status')}
          {!['paid', 'partially_paid', 'written_off'].includes(String(invoice.status)) && !(Number(invoice.writtenOffCents) > 0) && <p className="text-xs text-[var(--muted)]">{words('invoiceModalOptionsAndFooter.recordPaymentMarkInvoicePaid')}</p>}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
        <div className="space-y-2">
          <label htmlFor="inv-type" className="micro-label">{words('invoiceModalOptionsAndFooter.invoiceType')}</label>
          <select id="inv-type" aria-invalid={Boolean(fieldErrors['inv-type'])} aria-describedby={fieldErrors['inv-type'] ? 'inv-type-error' : undefined}
            value={invoice.type || 'standard'}
            onChange={(e) => setInvoice({ ...invoice, type: e.target.value as NonNullable<Invoice['type']> })}
            className="input-field w-full px-5 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
          >
            <option value="standard">{words('invoiceModalOptionsAndFooter.standard')}</option>
            <option value="recurring">{words('invoiceModalOptionsAndFooter.recurring')}</option>
            <option value="progress">{words('invoiceModalOptionsAndFooter.progress')}</option>
          </select>{fieldError('inv-type')}
        </div>

        <div className="space-y-2">
          <label htmlFor="inv-payment-terms" className="micro-label">{words('invoiceModalOptionsAndFooter.paymentTerms')}</label>
          <select id="inv-payment-terms" aria-invalid={Boolean(fieldErrors['inv-payment-terms'])} aria-describedby={fieldErrors['inv-payment-terms'] ? 'inv-payment-terms-error' : undefined}
            value={invoice.paymentTerms || 'due_on_receipt'}
            onChange={(e) => { setTermsInherited(false); if (isFixedTerm(e.target.value)) setDueDateEdited(false); setInvoice({ ...invoice, paymentTerms: e.target.value, ...(isFixedTerm(e.target.value) ? { dueDate: calculateDueDate(invoice.date || '', e.target.value) } : {}) }); }}
            className="input-field w-full px-5 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
          >
            {termOptions(paymentTermDays, invoice.paymentTerms).map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>{fieldError('inv-payment-terms')}
        </div>

        {invoice.type === 'recurring' && (
          <div className="space-y-2">
            <label htmlFor="inv-recurring-interval" className="micro-label">{words('invoiceModalOptionsAndFooter.recurringInterval')}</label>
            <select id="inv-recurring-interval" aria-invalid={Boolean(fieldErrors['inv-recurring-interval'])} aria-describedby={fieldErrors['inv-recurring-interval'] ? 'inv-recurring-interval-error' : undefined}
              value={invoice.recurringInterval || 'monthly'}
              onChange={(e) => setInvoice({ ...invoice, recurringInterval: e.target.value as NonNullable<Invoice['recurringInterval']> })}
              className="input-field w-full px-5 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
            >
              <option value="weekly">{words('invoiceModalOptionsAndFooter.weekly')}</option>
              <option value="monthly">{words('invoiceModalOptionsAndFooter.monthly')}</option>
              <option value="yearly">{words('invoiceModalOptionsAndFooter.yearly')}</option>
            </select>{fieldError('inv-recurring-interval')}
          </div>
        )}

        {invoice.type === 'progress' && (
          <div className="space-y-2">
            <label htmlFor="inv-progress-pct" className="micro-label">{words('invoiceModalOptionsAndFooter.progressPercentage')}</label>
            <input id="inv-progress-pct" aria-invalid={Boolean(fieldErrors['inv-progress-pct'])} aria-describedby={fieldErrors['inv-progress-pct'] ? 'inv-progress-pct-error' : undefined}
              type="number"
              min="0"
              max="100"
              value={invoice.progressPercentage || 0}
              onChange={(e) => setInvoice({ ...invoice, progressPercentage: Number.parseInt(e.target.value, 10) })}
              className="input-field w-full px-5 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
            />{fieldError('inv-progress-pct')}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <label htmlFor="inv-discount" className="micro-label">{words('invoiceModalOptionsAndFooter.discount', { currency })}</label>
          <input id="inv-discount" aria-invalid={Boolean(fieldErrors['inv-discount'])} aria-describedby={fieldErrors['inv-discount'] ? 'inv-discount-error' : undefined}
            type="number" step={amountStep(currency)} min="0" value={minorToMajor(invoice.discountCents || 0, currency)}
            onChange={(e) => setInvoice({ ...invoice, discountCents: TruthEngine.parseAmountToCents(e.target.value || '0', currency) })}
            className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-mono"
          />{fieldError('inv-discount')}
        </div>
        <div className="space-y-2">
          <label htmlFor="inv-deposit" className="micro-label">{words('invoiceModalOptionsAndFooter.deposit', { currency })}</label>
          <input id="inv-deposit" aria-invalid={Boolean(fieldErrors['inv-deposit'])} aria-describedby={fieldErrors['inv-deposit'] ? 'inv-deposit-help inv-deposit-error' : 'inv-deposit-help'}
            type="number" step={amountStep(currency)} min="0" value={minorToMajor(invoice.depositCents || 0, currency)}
            onChange={(e) => setInvoice({ ...invoice, depositCents: TruthEngine.parseAmountToCents(e.target.value || '0', currency) })}
            className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-mono"
          />{fieldError('inv-deposit')}
          <p id="inv-deposit-help" className="text-xs text-[var(--muted)]">{words('invoiceModalOptionsAndFooter.paidAdvanceBookedCustomerDeposits')}</p>
          {waitingCents > 0 && <p id="inv-deposit-waiting" role="status" className={`text-xs ${invoice.depositCents ? 'text-[var(--warn)]' : 'text-[var(--muted)]'}`}>
            {words('invoiceModalOptionsAndFooter.paymentWaiting', { amount: formatCurrency(waitingCents, currency) })}
          </p>}
        </div>
        <div className="space-y-2">
          <label htmlFor="inv-retainage" className="micro-label">{words('invoiceModalOptionsAndFooter.retainage', { currency })}</label>
          <input id="inv-retainage" aria-invalid={Boolean(fieldErrors['inv-retainage'])} aria-describedby={fieldErrors['inv-retainage'] ? 'inv-retainage-error' : undefined}
            type="number" step={amountStep(currency)} min="0" value={minorToMajor(invoice.retainageCents || 0, currency)}
            onChange={(e) => setInvoice({ ...invoice, retainageCents: TruthEngine.parseAmountToCents(e.target.value || '0', currency) })}
            className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-mono"
          />{fieldError('inv-retainage')}
          {(invoice.retainageCents || 0) > 0 && <>
            <label htmlFor="inv-retainage-day" className="micro-label">{words('heldBack.formDay')}</label>
            <input id="inv-retainage-day" type="date" min={invoice.date?.slice(0, 10)} value={heldBackDay(invoice)} aria-describedby="inv-retainage-day-help"
              onChange={e => setInvoice({ ...invoice, metadata: { ...invoice.metadata, [HELD_BACK_DAY]: e.target.value } })} className="input-field w-full" />
            <p id="inv-retainage-day-help" className="text-xs text-[var(--muted)]">{words('heldBack.formHelp')}</p>
          </>}
        </div>
        <div className="space-y-2">
          <label htmlFor="inv-milestone" className="micro-label">{words('invoiceModalOptionsAndFooter.milestoneProj')}</label>
          <input id="inv-milestone" aria-invalid={Boolean(fieldErrors['inv-milestone'])} aria-describedby={fieldErrors['inv-milestone'] ? 'inv-milestone-error' : undefined}
            type="text" value={invoice.milestone || ''}
            onChange={(e) => setInvoice({ ...invoice, milestone: e.target.value })}
            className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
          />{fieldError('inv-milestone')}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <label htmlFor="inv-currency" className="micro-label">{words('invoiceModalOptionsAndFooter.currency')}</label>
          <select id="inv-currency" aria-invalid={Boolean(fieldErrors['inv-currency'])} aria-describedby={fieldErrors['inv-currency'] ? 'inv-currency-error' : undefined}
            value={currency}
            onChange={(e) => onCurrencyPicked(e.target.value)}
            className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
          >
            {currencyChoices.map(c => <option key={c} value={c}>{c}</option>)}
          </select>{fieldError('inv-currency')}
          {currencyNote}
        </div>
        <div className="space-y-2">
          <label htmlFor="inv-exchange-rate" className="micro-label">{words('invoiceModalOptionsAndFooter.exchangeRate')}</label>
          <ExchangeRateInput key={currency} id="inv-exchange-rate" rate={rateShown} onRate={onRate} errorId={fieldErrors['inv-exchange-rate'] ? 'inv-exchange-rate-error' : undefined}
            size="px-4 py-3 font-mono" />{fieldError('inv-exchange-rate')}
          {rateNote && <p role="status" className="text-xs text-[var(--muted)] px-2">{rateNote}</p>}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-8 border-t border-[var(--line)] pt-8 mt-8">
        <div className="space-y-4">
          <div className="space-y-2">
            <label htmlFor="inv-memo" className="micro-label">{words('invoiceModalOptionsAndFooter.customerMemo')}</label>
            <textarea
              id="inv-memo"
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder={words('invoiceModalOptionsAndFooter.messageCustomer')}
              className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none resize-none h-24"
            />
          </div>
          <div className="space-y-2">
            <label htmlFor="inv-terms" className="micro-label">{words('invoiceModalOptionsAndFooter.termsConditions')}</label>
            <textarea
              id="inv-terms"
              value={terms}
              onChange={(e) => setTerms(e.target.value)}
              placeholder={words('invoiceModalOptionsAndFooter.standardTerms')}
              className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none resize-none h-24 text-xs"
            />
          </div>
        </div>
        <div className="space-y-4">
          <div className="space-y-2">
            <label htmlFor="inv-email-subject" className="micro-label">{words('invoiceModalOptionsAndFooter.emailSubject')}</label>
            <input id="inv-email-subject" aria-invalid={Boolean(fieldErrors['inv-email-subject'])} aria-describedby={fieldErrors['inv-email-subject'] ? 'inv-email-subject-error' : undefined}
              type="text"
              value={emailSubject}
              onChange={(e) => setEmailSubject(e.target.value)}
              placeholder={words('invoiceModalOptionsAndFooter.invoiceFromUs')}
              className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none"
            />{fieldError('inv-email-subject')}
          </div>
          {isGuest ? <p className="text-sm text-[var(--muted)]">{words('invoiceModalOptionsAndFooter.filesNotSavedSampleCompany')}</p> : invoice.id ? (
            <AttachmentsPanel target={{ collection: 'invoices', id: invoice.id, label: `Invoice ${invoice.number || ''}`.trim() }} />
          ) : (
            <StagedAttachmentsField
              inputId="inv-attachments"
              label={words('invoiceModalOptionsAndFooter.files')}
              recordNoun={words('invoiceModal.invoice')}
              files={attachments}
              setFiles={setAttachments}
              invalid={Boolean(fieldErrors['inv-attachments'])}
              describedBy={fieldErrors['inv-attachments'] ? 'inv-attachments-error' : undefined}
              fieldError={fieldError('inv-attachments')}
            />
          )}
        </div>
      </div>
    </DocumentMoreOptions>
  );
}

interface InvoiceModalFooterProps {
  invoice: Partial<Invoice>;
  currentWorkspaceId: string | null;
  totals: {
    subtotalCents: number;
    discountCents: number;
    amountCents: number;
    components: Array<{ name: string; rate: number; taxCents: number }>;
  };
  pricesIncludeTax: boolean;
  taxCode: TaxCode | null | undefined;
  depositCents: number;
  money: (cents: number) => string;
  setShowPdfPreview: (v: boolean) => void;
  requestClose: () => void;
  receipt: boolean;
  paidIntoId: string;
  setReceiptAccountId: (v: string) => void;
  paidIntoChoices: ChartAccount[];
  receiptMethod: string;
  setReceiptMethod: (v: string) => void;
  isSubmitting: boolean;
  handleAction: (e: React.FormEvent | null, status: Invoice['status']) => void;
  fieldErrors: Record<string, string>;
  fieldError: (id: string) => React.ReactNode;
}

export function InvoiceModalFooter({
  invoice,
  currentWorkspaceId,
  totals,
  pricesIncludeTax,
  taxCode,
  depositCents,
  money,
  setShowPdfPreview,
  requestClose,
  receipt,
  paidIntoId,
  setReceiptAccountId,
  paidIntoChoices,
  receiptMethod,
  setReceiptMethod,
  isSubmitting,
  handleAction,
  fieldErrors,
  fieldError,
}: InvoiceModalFooterProps) {
  const words = useArea(salesWords);
  return (
    <div data-print-hide className="shrink-0 p-3 md:p-6 border-t border-[var(--line)] bg-[var(--ink)]/50 flex flex-col sm:flex-row items-center justify-between gap-2">
      <div className="flex flex-col w-full sm:w-auto">
        <dl className="text-xs text-[var(--muted)] grid grid-cols-[auto_auto] gap-x-4 mb-1 tabular-nums" aria-label={words('invoiceModalOptionsAndFooter.invoiceTotals')}>
          <dt>{words('invoiceModalOptionsAndFooter.subtotal')}</dt><dd className="text-right font-mono">{money(totals.subtotalCents)}</dd>
          {totals.discountCents > 0 && <><dt>{words('invoiceModalOptionsAndFooter.discount2')}</dt><dd className="text-right font-mono">−{money(totals.discountCents)}</dd></>}
          {totals.components.map(c => <React.Fragment key={c.name}><dt>{pricesIncludeTax ? words('invoiceModalOptionsAndFooter.included', { name: c.name, rate: c.rate }) : `${c.name} ${c.rate}%`}</dt><dd className="text-right font-mono">{money(c.taxCents)}</dd></React.Fragment>)}
          {taxCode && taxCode.treatment !== 'standard' && <><dt>{words('invoiceModal.tax')}</dt><dd className="text-right">{TAX_TREATMENTS[taxCode.treatment]}</dd></>}
          {depositCents > 0 && <><dt>{words('invoiceModalOptionsAndFooter.total')}</dt><dd className="text-right font-mono">{money(totals.amountCents)}</dd><dt>{words('invoiceModalOptionsAndFooter.depositReceived')}</dt><dd className="text-right font-mono">−{money(depositCents)}</dd></>}
        </dl>
        {/* D-71: one line on a phone (label and amount side by side), stacked from sm up */}
        <div className="flex items-baseline justify-between gap-2 sm:flex-col sm:items-start sm:gap-0">
          <span className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{depositCents > 0 ? words('invoiceModalOptionsAndFooter.amountDue') : words('invoiceModalOptionsAndFooter.total')}</span>
          <span className="text-xl sm:text-2xl font-bold tabular-nums text-[var(--text)] font-mono">
            {money(totals.amountCents - depositCents)}
          </span>
        </div>
      </div>
      <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center justify-end gap-2 w-full sm:w-auto">
        {invoice.id && (
          <>
            <button
              type="button"
              onClick={() => setShowPdfPreview(true)}
              className="btn-tonal"
            >
              <Eye size={14} />
              {words('invoiceModalOptionsAndFooter.previewPdf')}
            </button>
            <button
              type="button"
              onClick={() => downloadDocumentPdf('invoice', invoice.id!, currentWorkspaceId || 'default', `invoice_${invoice.number || invoice.id}.pdf`)}
              className="btn-tonal"
            >
              <Download size={14} />
              {words('invoiceModalOptionsAndFooter.downloadPdf')}
            </button>
          </>
        )}
        <button
          type="button"
          onClick={requestClose}
          className="btn-tonal"
          aria-label={words('invoiceModalOptionsAndFooter.cancel')}
        >
          {words('invoiceModalOptionsAndFooter.cancel')}
        </button>
        {receipt ? (
          <>
            <label htmlFor="inv-paid-into" className="flex flex-col items-start gap-2 text-xs font-bold uppercase tracking-wider text-[var(--muted)]">
              {words('invoiceModalOptionsAndFooter.paidInto')}
              <AccountChoice id="inv-paid-into" aria-invalid={Boolean(fieldErrors['inv-paid-into'])} aria-describedby={fieldErrors['inv-paid-into'] ? 'inv-paid-into-error' : undefined} aria-label={words('invoiceModalOptionsAndFooter.paidInto')} accounts={paidIntoChoices} value={paidIntoId} onPick={setReceiptAccountId} none={words('invoiceModalOptionsAndFooter.noBankAccountChart')}
                className="px-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-xs font-medium normal-case text-[var(--text)]" />
            </label>
            {fieldError('inv-paid-into')}
            <label className="flex flex-col items-start gap-2 text-xs font-bold uppercase tracking-wider text-[var(--muted)]">
              {words('invoiceModalOptionsAndFooter.method')}
              <select aria-label={words('invoiceModalOptionsAndFooter.paymentMethod')} value={receiptMethod} onChange={e => setReceiptMethod(e.target.value)}
                className="input-field px-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-xs font-medium normal-case text-[var(--text)]">
                <option value="card">{words('invoiceModalOptionsAndFooter.card')}</option>
                <option value="cash">{words('invoiceModalOptionsAndFooter.cash')}</option>
                <option value="bank_transfer">{words('invoiceModalOptionsAndFooter.bankTransfer')}</option>
                <option value="check">{words('invoiceModalOptionsAndFooter.check')}</option>
                <option value="other">{words('invoiceModalOptionsAndFooter.other')}</option>
              </select>
            </label>
            <AsyncButton disabled={isSubmitting}
              type="button"
              onClick={(e) => handleAction(e, 'sent')}
              loadingText={words('invoiceModalOptionsAndFooter.saving')}
              icon={<Save size={16} />}
              className="px-6 py-3 bg-[var(--pos)] text-[var(--on-pos)] rounded-xl font-medium text-xs hover:bg-[var(--pos)] transition-all shadow-lg flex items-center gap-2"
            >
              {words('invoiceModalOptionsAndFooter.saveReceipt')}
            </AsyncButton>
          </>
        ) : (
          <>
            <AsyncButton disabled={isSubmitting}
              type="button"
              onClick={(e) => handleAction(e, 'draft')}
              loadingText={words('invoiceModalOptionsAndFooter.saving')}
              className="px-6 py-3 bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] rounded-xl font-medium text-xs hover:bg-[var(--elevated)] transition-all flex items-center gap-2"
            >
              {words('invoiceModalOptionsAndFooter.saveDraft')}
            </AsyncButton>
            <AsyncButton disabled={isSubmitting}
              type="submit"
              onClick={(e) => handleAction(e, 'pending')}
              loadingText={words('invoiceModalOptionsAndFooter.saving')}
              icon={<Save size={16} />}
              className="px-6 py-3 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl font-medium text-xs hover:brightness-95 transition-all shadow-lg flex items-center gap-2"
            >
              {words('invoiceModalOptionsAndFooter.saveClose')}
            </AsyncButton>
            <AsyncButton disabled={isSubmitting}
              type="button"
              onClick={(e) => handleAction(e, 'sent')}
              loadingText={words('invoiceModalOptionsAndFooter.sending')}
              className="px-6 py-3 bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] rounded-xl font-medium text-xs hover:bg-[var(--brass)] transition-all flex items-center gap-2"
            >
              {words('invoiceModalOptionsAndFooter.sendInvoice')}
            </AsyncButton>
          </>
        )}
      </div>
    </div>
  );
}

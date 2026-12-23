import React from 'react';
import { Download, Eye, Save } from 'lucide-react';
import DocumentMoreOptions from '../common/DocumentMoreOptions';
import AttachmentsPanel from '../common/AttachmentsPanel';
import StagedAttachmentsField from '../common/StagedAttachmentsField';
import AsyncButton from '../ui/AsyncButton';
import { hasInvoiceOptions } from '../../lib/documentOptions';
import { calculateDueDate, isFixedTerm, termOptions } from '../../lib/paymentTerms';
import { TruthEngine } from '../../modules/integrity/TruthEngine';
import { amountStep, getLocalDateISO, minorToMajor } from '../../lib/utils';
import { TAX_TREATMENTS, type TaxCode } from '../../lib/taxCodes';
import { downloadDocumentPdf } from '../../services/documentDownloads';
import type { ChartAccount, Invoice } from '../../types';

interface InvoiceMoreOptionsSectionProps {
  initialId?: string;
  invoice: Partial<Invoice>;
  setInvoice: React.Dispatch<React.SetStateAction<Partial<Invoice>>>;
  workspaceCurrency: string;
  currency: string;
  currencyChoices: string[];
  /** the person chose a currency themselves, so defaults stop filling it in */
  onCurrencyPicked: () => void;
  /** the rate the person typed for a currency on this form (useStartingCurrency) */
  typedRate: (currency: string) => number | undefined;
  rememberRate: (currency: string, rate: number) => void;
  /** whose default the currency is, and changing it (CurrencyDefaultNote) */
  currencyNote: React.ReactNode;
  paymentTermDays?: number[];
  setTermsInherited: (v: boolean) => void;
  setDueDateEdited: (v: boolean) => void;
  setRateTyped: (v: boolean) => void;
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
  typedRate,
  rememberRate,
  currencyNote,
  paymentTermDays,
  setTermsInherited,
  setDueDateEdited,
  setRateTyped,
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
  return (
    <DocumentMoreOptions kind="invoice" documentKey={initialId || 'new'} hasValues={hasInvoiceOptions(invoice, workspaceCurrency, { memo, terms, emailSubject, attachments: attachments.length }) || Boolean(fieldErrors['inv-number'])}>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <label htmlFor="inv-number" className="micro-label">Invoice Number</label>
          <input id="inv-number" aria-invalid={Boolean(fieldErrors['inv-number'])} aria-describedby={fieldErrors['inv-number'] ? 'inv-number-error' : undefined}
            type="text"
            required
            value={invoice.number}
            onChange={(e) => setInvoice({ ...invoice, number: e.target.value })}
            className="input-field w-full px-5 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-mono font-bold"
          />{fieldError('inv-number')}
        </div>
        <div className="space-y-2">
          <label htmlFor="inv-status" className="micro-label">Status</label>
          <select id="inv-status" aria-invalid={Boolean(fieldErrors['inv-status'])} aria-describedby={fieldErrors['inv-status'] ? 'inv-status-error' : undefined}
            value={invoice.status}
            disabled={invoice.status === 'paid'}
            onChange={(e) => setInvoice({ ...invoice, status: e.target.value as Invoice['status'] })}
            className="input-field w-full px-5 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
          >
            <option value="pending">Pending</option>
            <option value="sent">Sent</option>
            {invoice.status === 'paid' && <option value="paid" disabled>Paid (recorded payment)</option>}
            <option value="overdue">Overdue</option>
          </select>{fieldError('inv-status')}
          {invoice.status !== 'paid' && <p className="text-xs text-[var(--muted)]">Record a payment to mark this invoice paid.</p>}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
        <div className="space-y-2">
          <label htmlFor="inv-type" className="micro-label">Invoice Type</label>
          <select id="inv-type" aria-invalid={Boolean(fieldErrors['inv-type'])} aria-describedby={fieldErrors['inv-type'] ? 'inv-type-error' : undefined}
            value={invoice.type || 'standard'}
            onChange={(e) => setInvoice({ ...invoice, type: e.target.value as NonNullable<Invoice['type']> })}
            className="input-field w-full px-5 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
          >
            <option value="standard">Standard</option>
            <option value="recurring">Recurring</option>
            <option value="progress">Progress</option>
          </select>{fieldError('inv-type')}
        </div>

        <div className="space-y-2">
          <label htmlFor="inv-payment-terms" className="micro-label">Payment Terms</label>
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
            <label htmlFor="inv-recurring-interval" className="micro-label">Recurring Interval</label>
            <select id="inv-recurring-interval" aria-invalid={Boolean(fieldErrors['inv-recurring-interval'])} aria-describedby={fieldErrors['inv-recurring-interval'] ? 'inv-recurring-interval-error' : undefined}
              value={invoice.recurringInterval || 'monthly'}
              onChange={(e) => setInvoice({ ...invoice, recurringInterval: e.target.value as NonNullable<Invoice['recurringInterval']> })}
              className="input-field w-full px-5 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
            >
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
              <option value="yearly">Yearly</option>
            </select>{fieldError('inv-recurring-interval')}
          </div>
        )}

        {invoice.type === 'progress' && (
          <div className="space-y-2">
            <label htmlFor="inv-progress-pct" className="micro-label">Progress Percentage (%)</label>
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
          <label htmlFor="inv-discount" className="micro-label">Discount ({currency})</label>
          <input id="inv-discount" aria-invalid={Boolean(fieldErrors['inv-discount'])} aria-describedby={fieldErrors['inv-discount'] ? 'inv-discount-error' : undefined}
            type="number" step={amountStep(currency)} min="0" value={minorToMajor(invoice.discountCents || 0, currency)}
            onChange={(e) => setInvoice({ ...invoice, discountCents: TruthEngine.parseAmountToCents(e.target.value || '0', currency) })}
            className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-mono"
          />{fieldError('inv-discount')}
        </div>
        <div className="space-y-2">
          <label htmlFor="inv-deposit" className="micro-label">Deposit ({currency})</label>
          <input id="inv-deposit" aria-invalid={Boolean(fieldErrors['inv-deposit'])} aria-describedby={fieldErrors['inv-deposit'] ? 'inv-deposit-help inv-deposit-error' : 'inv-deposit-help'}
            type="number" step={amountStep(currency)} min="0" value={minorToMajor(invoice.depositCents || 0, currency)}
            onChange={(e) => setInvoice({ ...invoice, depositCents: TruthEngine.parseAmountToCents(e.target.value || '0', currency) })}
            className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-mono"
          />{fieldError('inv-deposit')}
          <p id="inv-deposit-help" className="text-xs text-[var(--muted)]">Paid in advance (booked to Customer Deposits). Tax stays on the full total; the deposit lowers the amount due.</p>
        </div>
        <div className="space-y-2">
          <label htmlFor="inv-retainage" className="micro-label">Retainage ({currency})</label>
          <input id="inv-retainage" aria-invalid={Boolean(fieldErrors['inv-retainage'])} aria-describedby={fieldErrors['inv-retainage'] ? 'inv-retainage-error' : undefined}
            type="number" step={amountStep(currency)} min="0" value={minorToMajor(invoice.retainageCents || 0, currency)}
            onChange={(e) => setInvoice({ ...invoice, retainageCents: TruthEngine.parseAmountToCents(e.target.value || '0', currency) })}
            className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-mono"
          />{fieldError('inv-retainage')}
        </div>
        <div className="space-y-2">
          <label htmlFor="inv-milestone" className="micro-label">Milestone / Proj.</label>
          <input id="inv-milestone" aria-invalid={Boolean(fieldErrors['inv-milestone'])} aria-describedby={fieldErrors['inv-milestone'] ? 'inv-milestone-error' : undefined}
            type="text" value={invoice.milestone || ''}
            onChange={(e) => setInvoice({ ...invoice, milestone: e.target.value })}
            className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
          />{fieldError('inv-milestone')}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <label htmlFor="inv-currency" className="micro-label">Currency</label>
          <select id="inv-currency" aria-invalid={Boolean(fieldErrors['inv-currency'])} aria-describedby={fieldErrors['inv-currency'] ? 'inv-currency-error' : undefined}
            value={currency}
            // the last currency's rate says nothing about this one: it is filled in or typed again
            onChange={(e) => { const typed = typedRate(e.target.value); onCurrencyPicked(); setRateTyped(Boolean(typed)); setInvoice({ ...invoice, currency: e.target.value, exchangeRate: typed ?? 1 }); }}
            className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-bold"
          >
            {currencyChoices.map(c => <option key={c} value={c}>{c}</option>)}
          </select>{fieldError('inv-currency')}
          {currencyNote}
        </div>
        <div className="space-y-2">
          <label htmlFor="inv-exchange-rate" className="micro-label">Exchange Rate</label>
          <input id="inv-exchange-rate" aria-invalid={Boolean(fieldErrors['inv-exchange-rate'])} aria-describedby={fieldErrors['inv-exchange-rate'] ? 'inv-exchange-rate-error' : undefined}
            type="number" step="any" min="0.0000000001" value={invoice.exchangeRate || 1}
            onChange={(e) => { setRateTyped(true); const rate = Number.parseFloat(e.target.value || '1'); rememberRate(currency, rate); setInvoice({ ...invoice, exchangeRate: rate, metadata: { ...invoice.metadata, rateUsed: { rate, date: invoice.date || getLocalDateISO(), source: 'typed' } } }); }}
            className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none font-mono"
          />{fieldError('inv-exchange-rate')}
          {rateNote && <p role="status" className="text-xs text-[var(--muted)] px-2">{rateNote}</p>}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-8 border-t border-[var(--line)] pt-8 mt-8">
        <div className="space-y-4">
          <div className="space-y-2">
            <label htmlFor="inv-memo" className="micro-label">Customer Memo</label>
            <textarea
              id="inv-memo"
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder="Message to customer..."
              className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none resize-none h-24"
            />
          </div>
          <div className="space-y-2">
            <label htmlFor="inv-terms" className="micro-label">Terms & Conditions</label>
            <textarea
              id="inv-terms"
              value={terms}
              onChange={(e) => setTerms(e.target.value)}
              placeholder="Standard terms..."
              className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none resize-none h-24 text-xs"
            />
          </div>
        </div>
        <div className="space-y-4">
          <div className="space-y-2">
            <label htmlFor="inv-email-subject" className="micro-label">Email Subject</label>
            <input id="inv-email-subject" aria-invalid={Boolean(fieldErrors['inv-email-subject'])} aria-describedby={fieldErrors['inv-email-subject'] ? 'inv-email-subject-error' : undefined}
              type="text"
              value={emailSubject}
              onChange={(e) => setEmailSubject(e.target.value)}
              placeholder="Invoice from us"
              className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none"
            />{fieldError('inv-email-subject')}
          </div>
          {isGuest ? <p className="text-sm text-[var(--muted)]">Files are not saved in the sample company. Sign in to attach files.</p> : invoice.id ? (
            <AttachmentsPanel target={{ collection: 'invoices', id: invoice.id, label: `Invoice ${invoice.number || ''}`.trim() }} />
          ) : (
            <StagedAttachmentsField
              inputId="inv-attachments"
              label="Files"
              recordNoun="invoice"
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
  return (
    <div data-print-hide className="shrink-0 p-3 md:p-6 border-t border-[var(--line)] bg-[var(--ink)]/50 flex flex-col sm:flex-row items-center justify-between gap-2">
      <div className="flex flex-col w-full sm:w-auto">
        <dl className="text-xs text-[var(--muted)] grid grid-cols-[auto_auto] gap-x-4 mb-1 tabular-nums" aria-label="Invoice totals">
          <dt>Subtotal</dt><dd className="text-right font-mono">{money(totals.subtotalCents)}</dd>
          {totals.discountCents > 0 && <><dt>Discount</dt><dd className="text-right font-mono">−{money(totals.discountCents)}</dd></>}
          {totals.components.map(c => <React.Fragment key={c.name}><dt>{c.name} {c.rate}%{pricesIncludeTax ? ' (included)' : ''}</dt><dd className="text-right font-mono">{money(c.taxCents)}</dd></React.Fragment>)}
          {taxCode && taxCode.treatment !== 'standard' && <><dt>Tax</dt><dd className="text-right">{TAX_TREATMENTS[taxCode.treatment]}</dd></>}
          {depositCents > 0 && <><dt>Total</dt><dd className="text-right font-mono">{money(totals.amountCents)}</dd><dt>Deposit received</dt><dd className="text-right font-mono">−{money(depositCents)}</dd></>}
        </dl>
        {/* D-71: one line on a phone (label and amount side by side), stacked from sm up */}
        <div className="flex items-baseline justify-between gap-2 sm:flex-col sm:items-start sm:gap-0">
          <span className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{depositCents > 0 ? 'Amount due' : 'Total'}</span>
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
              className="px-4 py-3 bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] dark:text-[var(--faint)] rounded-xl font-medium text-xs hover:bg-[var(--surface)] dark:hover:bg-[var(--surface)] transition-all flex items-center gap-1.5"
            >
              <Eye size={14} />
              Preview PDF
            </button>
            <button
              type="button"
              onClick={() => downloadDocumentPdf('invoice', invoice.id!, currentWorkspaceId || 'default', `invoice_${invoice.number || invoice.id}.pdf`)}
              className="px-4 py-3 bg-[var(--surface)] border border-[var(--line)] text-[var(--brass-text)] dark:text-[var(--brass-text)] rounded-xl font-medium text-xs hover:bg-[var(--brass-soft)] dark:hover:bg-[var(--brass)]/40 transition-all flex items-center gap-1.5"
            >
              <Download size={14} />
              Download PDF
            </button>
          </>
        )}
        <button
          type="button"
          onClick={requestClose}
          className="px-6 py-3 bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] rounded-xl font-medium text-xs hover:bg-[var(--ink)] transition-all"
          aria-label="Cancel"
        >
          Cancel
        </button>
        {receipt ? (
          <>
            <label className="flex flex-col items-start gap-2 text-xs font-bold uppercase tracking-wider text-[var(--muted)]">
              Paid into
              <select id="inv-paid-into" aria-invalid={Boolean(fieldErrors['inv-paid-into'])} aria-describedby={fieldErrors['inv-paid-into'] ? 'inv-paid-into-error' : undefined} aria-label="Paid into" value={paidIntoId} onChange={e => setReceiptAccountId(e.target.value)}
                className="input-field px-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-xs font-medium normal-case text-[var(--text)]">
                {paidIntoChoices.length === 0 && <option value="">No bank account in the chart</option>}
                {paidIntoChoices.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} – ` : ''}{a.name}</option>)}
              </select>
            </label>
            {fieldError('inv-paid-into')}
            <label className="flex flex-col items-start gap-2 text-xs font-bold uppercase tracking-wider text-[var(--muted)]">
              Method
              <select aria-label="Payment method" value={receiptMethod} onChange={e => setReceiptMethod(e.target.value)}
                className="input-field px-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-xs font-medium normal-case text-[var(--text)]">
                <option value="card">Card</option>
                <option value="cash">Cash</option>
                <option value="bank_transfer">Bank transfer</option>
                <option value="check">Check</option>
                <option value="other">Other</option>
              </select>
            </label>
            <AsyncButton disabled={isSubmitting}
              type="button"
              onClick={(e) => handleAction(e, 'sent')}
              loadingText="Saving..."
              icon={<Save size={16} />}
              className="px-6 py-3 bg-[var(--pos)] text-[var(--on-pos)] rounded-xl font-medium text-xs hover:bg-[var(--pos)] transition-all shadow-lg flex items-center gap-2"
            >
              Save receipt
            </AsyncButton>
          </>
        ) : (
          <>
            <AsyncButton disabled={isSubmitting}
              type="button"
              onClick={(e) => handleAction(e, 'draft')}
              loadingText="Saving..."
              className="px-6 py-3 bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] rounded-xl font-medium text-xs hover:bg-[var(--elevated)] transition-all flex items-center gap-2"
            >
              Save Draft
            </AsyncButton>
            <AsyncButton disabled={isSubmitting}
              type="submit"
              onClick={(e) => handleAction(e, 'pending')}
              loadingText="Saving..."
              icon={<Save size={16} />}
              className="px-6 py-3 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl font-medium text-xs hover:brightness-95 transition-all shadow-lg flex items-center gap-2"
            >
              Save & Close
            </AsyncButton>
            <AsyncButton disabled={isSubmitting}
              type="button"
              onClick={(e) => handleAction(e, 'sent')}
              loadingText="Sending..."
              className="px-6 py-3 bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] rounded-xl font-medium text-xs hover:bg-[var(--brass)] transition-all flex items-center gap-2"
            >
              Send Invoice
            </AsyncButton>
          </>
        )}
      </div>
    </div>
  );
}

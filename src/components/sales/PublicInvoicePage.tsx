import React, { useEffect, useRef, useState } from 'react';
import { Invoice } from '../../types';
import { formatCurrency, formatDate } from '../../lib/utils';
import { CheckCircle2, AlertCircle, Building2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTimeout } from '../../hooks/useTimeout';

import { BRAND_NAME } from '../../config/brand';
import { runCommand, ServerCommandError } from '../../lib/runCommand';
import { publicPagesWords } from '../../locales/areas/public-pages';
import { useArea } from '../../locales/useArea';
import { invoicePaidCents, invoiceWrittenOffCents } from '../../areas/sales/domain/invoiceState';
import { serverAnswer } from '../../locales/serverAnswer';
/** The invoice as the public link returns it, with what is still due. */
/** `payOnline`: the business connected its own Stripe account, so this invoice can be paid online (fail closed). */
/** What the server sends for a pay link; it always names the currency (publicInvoiceRoutes). */
type PublicInvoice = Invoice & { currency: string; business?: string; remainingBalanceCents?: number; payNowCents?: number; payPartOnline?: boolean; heldBackCents?: number; heldBackDay?: string; payOnline?: boolean; bankPayOnline?: boolean; howToPay?: { text: string; link: string } };

export default function PublicInvoicePage() {
  const t = useArea(publicPagesWords);
  const [invoice, setInvoice] = useState<PublicInvoice | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [payError, setPayError] = useState('');
  const [paying, setPaying] = useState<'card' | 'ach' | 'whole' | null>(null);
  const isPaying = paying !== null;
  const payingRef = useRef(false);
  const { setSafeTimeout } = useTimeout();

  useEffect(() => {
    const token = window.location.pathname.split('/i/')[1];
    if (!token) {
      setSafeTimeout(() => setError(publicPagesWords.t('publicInvoicePage.invalidInvoiceLink')), 0);
      setSafeTimeout(() => setLoading(false), 0);
      return;
    }

    // `token: null` is the explicit "no session": this is a customer's link, and sending the signed-in person's
    // credentials from this browser to a public route would be worse than useless.
    //
    // A dead link is answered 404 *with a sentence for the customer in it* ("Invoice not found", "This invoice was
    // cancelled"), so the refusal body is what the page shows — not a generic failure line.
    // the link from an email says which email it was, so the business sees who opened the invoice
    const email = new URLSearchParams(window.location.search).get('e');
    runCommand<{ invoice?: Invoice }>({ path: `/api/v1/invoices/public/${token}${email ? `?e=${encodeURIComponent(email)}` : ''}`, token: null })
      .then(data => setInvoice(data?.invoice as PublicInvoice))
      .catch(err => {
        const said = err instanceof ServerCommandError ? (err.body as { error?: string } | null)?.error : null;
        if (!said) console.error(err);
        setError(said || publicPagesWords.t('publicInvoicePage.failedLoadInvoice'));
      })
      .finally(() => {
        setLoading(false);
      });
  }, [setSafeTimeout]);

  const handlePay = async (paymentMethod: 'card' | 'us_bank_account', whole = false, trigger: 'card' | 'ach' | 'whole' = 'card') => {
    if (!invoice || payingRef.current) return;
    payingRef.current = true;
    setPaying(trigger);
    setPayError('');
    try {
      const data = await runCommand<{ url?: string; error?: string }>({
        path: `/api/v1/invoices/public/${invoice.paymentToken}/pay`,
        method: 'POST',
        token: null,
        body: whole ? { paymentMethod, whole } : { paymentMethod },
      }) ?? {};
      if (data.url) {
        window.location.href = data.url;
      } else {
        const message = serverAnswer(data.error) || t('publicInvoicePage.failedInitiatePayment');
        setPayError(message);
        toast.error(message);
        payingRef.current = false;
        setPaying(null);
      }
    } catch (err) {
      console.error(err);
      const message = err instanceof ServerCommandError ? err.message : t('publicInvoicePage.paymentError');
      setPayError(message);
      toast.error(message);
      payingRef.current = false;
      setPaying(null);
    }
  };

  if (loading) {
    return <main className="min-h-screen flex items-center justify-center bg-[var(--surface)]"><div role="status" aria-label={t('publicInvoicePage.loadingInvoice')} className="flex flex-col items-center gap-3"><div className="animate-spin w-8 h-8 border-4 border-[var(--pos)]/30 border-t-transparent rounded-full" aria-hidden="true" /><p className="text-sm text-[var(--muted)]">{t('publicInvoicePage.loadingInvoice')}</p></div></main>;
  }

  if (error || !invoice) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-[var(--surface)] p-6">
        <div className="bg-[var(--panel)] p-8 rounded-2xl shadow-xl max-w-md w-full text-center">
          <AlertCircle className="w-16 h-16 text-[var(--neg)] mx-auto mb-4" aria-hidden="true" />
          <h1 className="text-2xl font-bold mb-2">{t('publicInvoicePage.unableLoadInvoice')}</h1>
          <p className="text-[var(--muted)] mb-6">{error}</p>
        </div>
      </main>
    );
  }

  const currency = invoice.currency;
  const writtenOffCents = invoiceWrittenOffCents(invoice);
  const isWrittenOff = invoice.status === 'written_off' || writtenOffCents > 0;
  const paidCents = invoicePaidCents(invoice);
  const dueCents = isWrittenOff ? 0 : invoice.remainingBalanceCents ?? Math.max(0, invoice.amountCents - (invoice.depositCents || 0) - (invoice.amountPaidCents || 0) - writtenOffCents);
  // a part that was asked for, or what is due without what may still be held back; the customer may always pay all
  const nowCents = Math.min(invoice.payNowCents ?? dueCents, dueCents);
  // the asked part may be one that cannot be charged exactly: then the button pays the whole invoice
  const buttonCents = invoice.payPartOnline === false ? dueCents : nowCents;
  const payAll = buttonCents > nowCents;
  const isPaid = !isWrittenOff && (invoice.status === 'paid' || dueCents <= 0);

  return (
    <main className="min-h-screen bg-[var(--surface)] py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-3xl mx-auto space-y-8">
        
        {/* Header */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl flex items-center justify-center">
              <Building2 size={24} />
            </div>
            <div>
              {invoice.business && <p className="text-sm text-[var(--muted)]"><bdi>{invoice.business}</bdi></p>}
              <h1 className="text-xl font-bold text-[var(--text)]">{t('publicInvoicePage.invoice', { number: invoice.number ?? '' })}</h1>
              <p className="text-sm text-[var(--muted)]">{t('publicInvoicePage.issued', { date: formatDate(invoice.date || '') })}</p>
            </div>
          </div>
          
          <div className="flex gap-3">
            {isWrittenOff ? (
              <div className="px-4 py-2 bg-[var(--warn-soft)] text-[var(--warn)] rounded-lg flex items-center gap-2 font-medium">
                {t('publicInvoicePage.writtenOff')}
              </div>
            ) : isPaid ? (
              <div className="px-4 py-2 bg-[var(--pos)]/10 text-[var(--pos)] rounded-lg flex items-center gap-2 font-medium">
                <CheckCircle2 size={18} />
                {t('publicInvoicePage.paid')}
              </div>
            ) : invoice.payOnline !== true ? invoice.howToPay ? null : (
              <p role="status" className="max-w-xs text-sm text-[var(--muted)]">{t('publicInvoicePage.onlinePaymentIsntSetUp')}</p>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {currency.toUpperCase() === 'USD' && invoice.bankPayOnline === true && (
                  <button
                    type="button"
                    onClick={() => void handlePay('us_bank_account', payAll, 'ach')}
                    disabled={isPaying}
                    aria-busy={paying === 'ach'}
                    className="btn-tonal"
                  >
                    {paying === 'ach' ? t('publicInvoicePage.processing') : t('publicInvoicePage.bankTransferAch')}
                  </button>
                )}
                <button
                  onClick={() => void handlePay('card', payAll, 'card')}
                  disabled={isPaying}
                  aria-busy={paying === 'card'}
                  className="btn-primary tabular-nums"
                >
                  {paying === 'card' ? t('publicInvoicePage.processing') : t('publicInvoicePage.payCard', { amount: formatCurrency(buttonCents, currency) })}
                </button>
                {buttonCents < dueCents && (
                  <button type="button" onClick={() => void handlePay('card', true, 'whole')} disabled={isPaying} aria-busy={paying === 'whole'} className="btn-quiet">
                    {paying === 'whole' ? t('publicInvoicePage.processing') : t('publicInvoicePage.payWhole', { amount: formatCurrency(dueCents, currency) })}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {payError && <p id="public-invoice-pay-error" role="alert" className="rounded-xl border border-[var(--neg)]/30 bg-[var(--panel)] px-4 py-3 text-sm text-[var(--neg)]">{payError}</p>}

        {/* Invoice Body */}
        <div className="bg-[var(--panel)] rounded-2xl shadow-sm border border-[var(--line)] overflow-hidden">
          <div className="p-8 sm:p-12">
            <div className="flex flex-col sm:flex-row justify-between gap-8 mb-12">
              <div>
                <h3 className="text-sm font-semibold text-[var(--faint)] uppercase tracking-wider mb-2">{t('publicInvoicePage.billed')}</h3>
                <p className="text-lg font-medium text-[var(--text)]">{invoice.customerName}</p>
              </div>
              <div className="sm:text-right">
                <h3 className="text-sm font-semibold text-[var(--faint)] uppercase tracking-wider mb-2">{t('publicInvoicePage.totalAmount')}</h3>
                <p className="text-4xl font-bold text-[var(--text)] tabular-nums">{formatCurrency(invoice.amountCents, currency)}</p>
                {(invoice.depositCents || 0) > 0 && (
                  <p className="text-sm text-[var(--muted)] mt-1 tabular-nums">{t('publicInvoicePage.depositReceived', { amount: formatCurrency(invoice.depositCents || 0, currency) })}</p>
                )}
                {paidCents > 0 && (
                  <p className="text-sm text-[var(--muted)] mt-1 tabular-nums">{t('publicInvoicePage.paid2', { amount: formatCurrency(paidCents, currency) })}</p>
                )}
                {writtenOffCents > 0 && (
                  <p className="text-sm text-[var(--warn)] mt-1 tabular-nums">{t('publicInvoicePage.writtenOff')}: {formatCurrency(writtenOffCents, currency)}{invoice.writtenOffAt ? ` · ${formatDate(String(invoice.writtenOffAt).slice(0, 10))}` : ''}</p>
                )}
                {!isPaid && (
                  <p className="text-sm text-[var(--text)] mt-1 tabular-nums">{t('publicInvoicePage.amountDue', { amount: formatCurrency(dueCents, currency), date: formatDate(invoice.dueDate || '') })}</p>
                )}
                {!isPaid && nowCents < dueCents && (
                  <p className="text-sm font-semibold text-[var(--text)] mt-1 tabular-nums">{t('publicInvoicePage.askedNow', { amount: formatCurrency(nowCents, currency) })}</p>
                )}
                {!isPaid && (invoice.heldBackCents || 0) > 0 && (
                  <p className="text-sm text-[var(--muted)] mt-1 tabular-nums">{invoice.heldBackDay
                    ? t('publicInvoicePage.heldBackUntil', { amount: formatCurrency(invoice.heldBackCents || 0, currency), date: formatDate(invoice.heldBackDay) })
                    : t('publicInvoicePage.heldBack', { amount: formatCurrency(invoice.heldBackCents || 0, currency) })}</p>
                )}
              </div>
            </div>

            {!isPaid && invoice.howToPay && (
              <section aria-labelledby="how-to-pay" className="mb-8 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-2">
                <h3 id="how-to-pay" className="text-base font-bold text-[var(--text)]">{t('publicInvoicePage.howToPay')}</h3>
                {invoice.howToPay.text && <p dir="auto" className="whitespace-pre-wrap break-words text-[var(--text)]">{invoice.howToPay.text}</p>}
                {invoice.number && <p className="text-sm text-[var(--muted)]">{t('publicInvoicePage.payReference', { number: invoice.number })}</p>}
                {invoice.howToPay.link.startsWith('https://') && <a href={invoice.howToPay.link} target="_blank" rel="noopener noreferrer nofollow" className="btn-tonal">{t('publicInvoicePage.payAt', { site: new URL(invoice.howToPay.link).hostname })}</a>}
              </section>
            )}

            <div className="mb-8">
              <h3 className="text-sm font-semibold text-[var(--faint)] uppercase tracking-wider mb-4">{t('freeInvoiceMaker.description')}</h3>
              <p className="text-[var(--text)]">{invoice.metadata?.memo || t('publicInvoicePage.servicesRendered')}</p>
            </div>

          </div>
          <div className="bg-[var(--surface)] p-6 border-t border-[var(--line)] flex justify-between items-center text-sm text-[var(--muted)]">
            <p>{t('publicInvoicePage.powered', { product: BRAND_NAME })}</p>
          </div>
        </div>

      </div>
    </main>
  );
}

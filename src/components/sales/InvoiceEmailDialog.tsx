import { runCommand } from '../../lib/runCommand';
import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Mail, X } from 'lucide-react';
import type { Invoice } from '../../types';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { deliveryLabel, deliveryPhrase, preferredDelivery } from '../../lib/delivery';
import { approvalDetail, approvalStatus, isApproverRole } from '../../lib/invoiceApproval';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { salesWords } from '../../locales/areas/sales';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';
import { addressesOf, MOST_ADDRESSES, notAnAddress, sendToEach } from '../../areas/sales/domain/emailRecipients';

/**
 * Email an invoice or a payment reminder to the customer, and see every email sent for it
 * (send log with bounces and complaints, BL-05). Server: src/server/routes/emailRoutes.ts.
 */

interface LogEvent { event: string; recipient: string; subject: string | null; template: string | null; error: string | null; againstPreference: string | null; times?: number | null; timestamp: string }

const EVENT_LABEL: Record<string, string> = { get sent() { return salesWords.t('invoiceEmailDialog.sent'); }, get failed() { return salesWords.t('invoiceEmailDialog.failed'); }, get bounced() { return salesWords.t('invoiceEmailDialog.bounced'); }, get complaint() { return salesWords.t('invoiceEmailDialog.markedAsSpam'); }, get delivered() { return salesWords.t('invoiceEmailDialog.delivered'); }, get pending() { return salesWords.t('invoiceEmailDialog.onItsWay'); }, get sending() { return salesWords.t('invoiceEmailDialog.onItsWay'); }, get ambiguous() { return salesWords.t('invoiceEmailDialog.notKnown'); }, get opened() { return salesWords.t('invoiceEmailDialog.opened'); } };
const GOOD = new Set(['sent', 'delivered', 'opened']);

interface SendAnswer { to?: string }
interface LogAnswer { events?: LogEvent[] }
async function authorized(path: string, init?: { method?: 'POST' | 'PUT'; body?: unknown; rawBody?: string }) {
  return runCommand<SendAnswer & LogAnswer>({ path, method: init?.method, body: init?.body, rawBody: init?.rawBody });
}

export default function InvoiceEmailDialog({ invoice, onClose }: { invoice: Invoice; onClose: () => void }) {
  const t = useArea(salesWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const uid = useAuthStore(s => s.user?.uid || '');
  const customer = useLedgerStore(s => s.customers).find(c => c.id === invoice.customerId);
  useLedgerCollections('customers');
  const overdue = !!invoice.dueDate && invoice.status !== 'paid' && invoice.status !== 'draft';
  // Y-27: the customer's own choice of how documents reach them; sending by hand still works, it just
  // says so up front and in the log.
  const paperCopy = preferredDelivery(customer) !== 'email';
  // BE-04: over the approval limit the invoice may not go out on its own; the dialog says why, and
  // for someone allowed to sign, sending it *is* the approval.
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const approvalState = approvalStatus(invoice, workspace?.invoiceApproval, workspace?.currency || openBooksCurrency());
  const held = approvalState === 'awaiting' || approvalState === 'rejected';
  const canSign = isApproverRole(useCurrentRole());
  const [to, setTo] = useState(() => String(invoice.metadata?.sentTo || customer?.email || ''));
  const [template, setTemplate] = useState<'invoice' | 'reminder'>(overdue && invoice.status !== 'pending' ? 'reminder' : 'invoice');
  const [savedDraft, setSavedDraft] = useState(() => ({
    to: String(invoice.metadata?.sentTo || customer?.email || ''),
    template: (overdue && invoice.status !== 'pending' ? 'reminder' : 'invoice') as 'invoice' | 'reminder',
  }));
  const [log, setLog] = useState<{ key: string; events?: LogEvent[]; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const dirty = to !== savedDraft.to || template !== savedDraft.template;
  const guardedClose = useGuardedClose(dirty, t('invoiceEmailDialog.email'), onClose);
  const requestClose = () => { if (!busy) guardedClose(); };
  const { dialogProps, titleId } = useDialog(requestClose);
  const base = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/emails`;
  const logKey = JSON.stringify([base, invoice.id, uid, version]);
  const events = log?.key === logKey ? log.events : undefined;
  const logError = log?.key === logKey ? log.error : undefined;

  useEffect(() => {
    let cancelled = false;
    authorized(`${base}/log/${encodeURIComponent(invoice.id)}`)
      .then(data => {
        if (!Array.isArray(data?.events)) throw new Error(salesWords.t('invoiceEmailDialog.serverReturnedInvalidSendLog'));
        if (!cancelled) setLog({ key: logKey, events: data.events });
      })
      .catch(err => { if (!cancelled) setLog({ key: logKey, error: err instanceof Error ? err.message : salesWords.t('invoiceEmailDialog.sendLogCouldNotBe') }); });
    return () => { cancelled = true; };
  }, [base, invoice.id, logKey]);

  const send = async () => {
    if (busy) return;
    const wrong = notAnAddress(to);
    if (wrong) { toast.error(t('invoiceEmailDialog.notAnAddress', { wrong })); return; }
    if (addressesOf(to).length > MOST_ADDRESSES) { toast.error(t('invoiceEmailDialog.tooManyPeople', { most: MOST_ADDRESSES })); return; }
    setBusy(true);
    try {
      // each person gets an email of their own, so the log says who opened the invoice
      const { sent, failed } = await sendToEach(addressesOf(to), async address => {
        const data = await authorized(`${base}/invoices/${encodeURIComponent(invoice.id)}`, { method: 'POST', body: { template, to: address } });
        return String(data.to);
      });
      if (sent.length) {
        toast.success(t(template === 'reminder' ? 'invoiceEmailDialog.reminderEmailed' : 'invoiceEmailDialog.invoiceEmailed', { to: sent.join(', ') }));
        setVersion(v => v + 1);
      }
      // what did not go out stays in the box, so pressing Send again does not email the others twice
      const left = failed.length ? failed.map(one => one.address).join(', ') : to;
      setTo(left);
      if (sent.length) setSavedDraft({ to: left, template });
      for (const one of failed) toast.error(addressesOf(to).length > 1 ? t('invoiceEmailDialog.notSentTo', { to: one.address, reason: one.reason || t('invoiceEmailDialog.emailCouldNotBeSent') }) : one.reason || t('invoiceEmailDialog.emailCouldNotBeSent'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-lg rounded-xl border border-[var(--line)] bg-[var(--surface)] shadow-xl">
        <div className="flex items-center justify-between border-b border-[var(--line)] p-4">
          <h2 id={titleId} className="text-sm font-bold text-[var(--text)] inline-flex items-center gap-2">
            <Mail className="w-4 h-4" aria-hidden="true" /> {t('invoiceEmailDialog.emailInvoice', { number: invoice.number || invoice.id })}
          </h2>
          <button type="button" onClick={requestClose} disabled={busy} aria-busy={false} className="dialog-close p-1 text-[var(--muted)] disabled:opacity-50" aria-label={t('customerTaxCertificatesButton.close')}><X className="w-4 h-4" aria-hidden="true" /></button>
        </div>
        <div className="space-y-3 p-4 text-sm">
          <div>
            <label htmlFor="email-to" className="mb-1 block text-xs font-semibold text-[var(--text)]">{t('invoiceEmailDialog.to')}</label>
            <input id="email-to" type="text" inputMode="email" autoComplete="email" aria-describedby="email-to-help" value={to} onChange={e => setTo(e.target.value)} className="input-field w-full rounded-lg border border-[var(--line)] bg-[var(--panel)] px-3 py-2 text-[var(--text)]" />
            <p id="email-to-help" className="mt-1 text-xs text-[var(--muted)]">{t('invoiceEmailDialog.severalPeople')}</p>
          </div>
          <div>
            <label htmlFor="email-template" className="mb-1 block text-xs font-semibold text-[var(--text)]">{t('invoiceEmailDialog.email2')}</label>
            <select id="email-template" value={template} onChange={e => setTemplate(e.target.value as 'invoice' | 'reminder')} className="input-field w-full rounded-lg border border-[var(--line)] bg-[var(--panel)] px-3 py-2 text-[var(--text)]">
              <option value="invoice">{t('invoiceEmailDialog.invoice')}</option>
              <option value="reminder">{t('invoiceEmailDialog.paymentReminder')}</option>
            </select>
            <p className="mt-1 text-xs text-[var(--muted)]">{t('invoiceEmailDialog.textComesFromSettingsEmails')}</p>
          </div>
          {paperCopy && (
            <p className="text-xs text-[var(--neg)]">
              {t('invoiceEmailDialog.customerAskedSettingsDocumentsGo', { deliveryPhrase: deliveryPhrase(preferredDelivery(customer)), name: customer?.name || t('invoiceEmailDialog.customer') })}
            </p>
          )}
          {held && (
            <p className="text-xs text-[var(--neg)]">
              {t(canSign ? 'invoiceEmailDialog.pressingSendEmailsRecordsYour' : 'invoiceEmailDialog.ownerAccountantApprovesFromInvoice', { approvalDetail: approvalDetail(approvalState, workspace?.invoiceApproval, invoice.approval, workspace?.currency) })}
            </p>
          )}
          <button type="button" disabled={busy || !addressesOf(to).length || invoice.status === 'draft' || (held && !canSign)} aria-busy={busy} aria-label={held && canSign ? t('invoiceEmailDialog.approveSend') : paperCopy ? t('invoiceEmailDialog.emailAnyway') : t('invoiceEmailDialog.send')} onClick={send}
            className="rounded-lg bg-[var(--brass)] px-4 py-2 text-sm font-bold text-[var(--on-brass)] disabled:opacity-100 disabled:cursor-not-allowed disabled:bg-[var(--surface)] disabled:text-[var(--muted)]">
            {busy ? t('emailStatementsButton.sending') : held && canSign ? t('invoiceEmailDialog.approveSend') : paperCopy ? t('invoiceEmailDialog.emailAnyway') : t('invoiceEmailDialog.send')}
          </button>
          {invoice.status === 'draft' && <p className="text-xs text-[var(--muted)]">{t('invoiceEmailDialog.saveInvoiceAsFinalBefore')}</p>}

          <div className="border-t border-[var(--line)] pt-3">
            <p className="mb-2 text-xs font-semibold text-[var(--muted)]">{t('invoiceEmailDialog.emailsInvoice')}</p>
            {logError ? (
              <div role="alert" className="text-xs text-[var(--neg)]">
                <p>{t('invoiceEmailDialog.couldNotLoadSendLog', { logError })}</p>
                <button type="button" onClick={() => setVersion(v => v + 1)} className="min-h-11 underline">{t('invoiceEmailDialog.retryLoadingSendLog')}</button>
              </div>
            ) : !events ? <p className="text-xs text-[var(--muted)]">{t('invoiceEmailDialog.loading')}</p>
              : events.length === 0 ? <p className="text-xs text-[var(--muted)]">{t('invoiceEmailDialog.noneYet')}</p>
              : (
                <ul role="region" aria-label={t('invoiceEmailDialog.emailsInvoice')} tabIndex={0} className="max-h-48 space-y-1 overflow-auto text-xs">
                  {events.map(e => (
                    <li key={`${e.timestamp}:${e.event}:${e.recipient}`} className="flex justify-between gap-3">
                      <span className={GOOD.has(e.event) ? 'text-[var(--text)]' : 'text-[var(--neg)]'}>
                        {EVENT_LABEL[e.event] || e.event}{e.template === 'reminder' ? ` ${t('invoiceEmailDialog.reminder', { recipient: e.recipient, value: e.error ? ` · ${e.error}` : '' })}` : ` · ${e.recipient}${e.error ? ` · ${e.error}` : ''}`}
                        {(e.times || 0) > 1 ? ` · ${t('invoiceEmailDialog.times', { count: String(e.times) })}` : null}
                        {e.againstPreference ? <span className="text-[var(--neg)]"> {t('invoiceEmailDialog.againstTheirChoice', { deliveryLabel: deliveryLabel(e.againstPreference) })}</span> : null}
                      </span>
                      <span className="shrink-0 text-[var(--muted)]">{e.timestamp.slice(0, 16).replace('T', ' ')}</span>
                    </li>
                  ))}
                </ul>
              )}
          </div>
        </div>
      </div>
    </div>
  );
}

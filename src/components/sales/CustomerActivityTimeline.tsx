import React, { useEffect, useMemo, useState } from 'react';
import { Clock, DollarSign, FileText, Mail, StickyNote } from 'lucide-react';
import { runCommand } from '../../lib/runCommand';
import {
  buildCustomerActivityTimeline,
  type CustomerActivityItem,
  type CustomerActivityKind,
  type CustomerEmailEventInput,
} from '../../lib/customerActivityTimeline';
import { formatCurrency } from '../../lib/utils';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import type { Customer, Invoice, Payment } from '../../types';
import { salesWords } from '../../locales/areas/sales';
import { useArea } from '../../locales/useArea';

export interface CustomerActivityTimelineProps {
  customer: Customer;
  invoices: Invoice[];
  payments: Payment[];
  baseCurrency: string;
}

type TimelineFilter = 'all' | CustomerActivityKind;

const LABELS = {
  en: {
    heading: 'Activity timeline',
    all: 'All',
    invoice: 'Invoices',
    payment: 'Payments',
    email: 'Emails',
    note: 'Notes',
    empty: 'No activity recorded for this customer yet.',
    invoicePrefix: 'Invoice',
    open: 'Open',
    paymentReceived: 'Payment received',
    emailInvoice: 'Invoice emailed',
    emailReminder: 'Reminder emailed',
    emailDunning: 'Dunning email',
    emailStatement: 'Statement emailed',
    emailReceipt: 'Payment receipt emailed',
    emailGeneric: 'Email',
    step: 'Step',
    to: 'to',
    by: 'by',
  },
  he: {
    heading: 'ציר פעילות לקוח',
    all: 'הכל',
    invoice: 'חשבוניות',
    payment: 'תקבולים',
    email: 'אימיילים',
    note: 'הערות',
    empty: 'טרם נרשמה פעילות עבור לקוח זה.',
    invoicePrefix: 'חשבונית',
    open: 'יתרה פתוחה',
    paymentReceived: 'התקבל תשלום',
    emailInvoice: 'חשבונית נשלחה באימייל',
    emailReminder: 'תזכורת נשלחה באימייל',
    emailDunning: 'מכתב התראה באימייל',
    emailStatement: 'דף חשבון נשלח באימייל',
    emailReceipt: 'אישור תשלום נשלח באימייל',
    emailGeneric: 'אימייל',
    step: 'שלב',
    to: 'אל',
    by: 'ע״י',
  },
} as const;

function emailTitle(item: CustomerActivityItem, t: (typeof LABELS)['en'] | (typeof LABELS)['he']): string {
  const tpl = item.emailTemplate;
  let base: string = t.emailGeneric;
  if (tpl === 'invoice') base = t.emailInvoice;
  else if (tpl === 'reminder') base = t.emailReminder;
  else if (tpl === 'dunning') base = item.dunningStep ? `${t.emailDunning} (${t.step} ${item.dunningStep})` : t.emailDunning;
  else if (tpl === 'statement') base = t.emailStatement;
  else if (tpl === 'receipt') base = t.emailReceipt;
  return item.invoiceNumber ? `${base} · ${item.invoiceNumber}` : base;
}

const EMPTY_EMAIL_EVENTS: CustomerEmailEventInput[] = [];

export default function CustomerActivityTimeline({
  customer,
  invoices,
  payments,
  baseCurrency,
}: CustomerActivityTimelineProps) {
  const words = useArea(salesWords);
  const language = useUIStore(s => s.language);
  const t = language === 'he' ? LABELS.he : LABELS.en;
  const isGuest = useAuthStore(s => s.isGuest);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);

  const [emailResult, setEmailResult] = useState<{ workspaceId: string; customerId: string; events: CustomerEmailEventInput[] } | null>(null);
  const emailEvents = !isGuest && emailResult?.workspaceId === workspaceId && emailResult?.customerId === customer.id
    ? emailResult.events : EMPTY_EMAIL_EVENTS;
  const [filter, setFilter] = useState<TimelineFilter>('all');

  useEffect(() => {
    let active = true;
    if (isGuest || !workspaceId || !customer.id) {
      return () => { active = false; };
    }
    void runCommand<{ events?: CustomerEmailEventInput[] }>({
      path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/emails/log/${encodeURIComponent(customer.id)}?scope=customer`,
    })
      .then(json => {
        if (active && Array.isArray(json.events)) {
          setEmailResult({ workspaceId, customerId: customer.id, events: json.events });
        }
      })
      .catch(() => {
        // Offline or unconfigured mail log leaves local invoice/payment/note timeline intact
      });
    return () => {
      active = false;
    };
  }, [customer.id, isGuest, workspaceId]);

  const items = useMemo(
    () => buildCustomerActivityTimeline({ customer, invoices, payments, emailEvents, baseCurrency }),
    [baseCurrency, customer, emailEvents, invoices, payments],
  );

  const visible = useMemo(
    () => (filter === 'all' ? items : items.filter(item => item.kind === filter)),
    [filter, items],
  );

  const filterOptions: Array<{ key: TimelineFilter; label: string }> = [
    { key: 'all', label: t.all },
    { key: 'invoice', label: t.invoice },
    { key: 'payment', label: t.payment },
    { key: 'email', label: t.email },
    { key: 'note', label: t.note },
  ];

  return (
    <section
      aria-label={t.heading}
      data-testid="customer-activity-timeline"
      className="bg-[var(--panel)] rounded-xl border border-[var(--line)] overflow-hidden"
    >
      <div className="p-4 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-[var(--text)] flex items-center gap-2 text-sm">
          <Clock className="w-4 h-4 text-[var(--brass-text)]" aria-hidden="true" />
          {t.heading} ({visible.length})
        </h2>
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t.heading}>
          {filterOptions.map(opt => (
            <button
              key={opt.key}
              type="button"
              aria-pressed={filter === opt.key}
              onClick={() => setFilter(opt.key)}
              className="option-state px-2.5 py-1 rounded-full text-xs font-medium border border-transparent text-[var(--muted)] hover:bg-[var(--elevated)] hover:text-[var(--text)]"
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="p-6 text-center text-sm text-[var(--muted)] dark:text-[var(--faint)]">{t.empty}</div>
      ) : (
        <ol className="divide-y divide-[var(--line)] max-h-[420px] overflow-y-auto">
          {visible.map(item => (
            <li key={item.id} className="p-4 flex items-start justify-between gap-3 text-sm">
              <div className="flex items-start gap-3 min-w-0">
                <span className="mt-0.5 shrink-0 text-[var(--muted)]" aria-hidden="true">
                  {item.kind === 'invoice' && <FileText className="w-4 h-4 text-[var(--brass-text)] dark:text-[var(--brass-text)]" />}
                  {item.kind === 'payment' && <DollarSign className="w-4 h-4 text-[var(--pos)]" />}
                  {item.kind === 'email' && <Mail className="w-4 h-4 text-[var(--brass-text)] dark:text-[var(--brass-text)]" />}
                  {item.kind === 'note' && <StickyNote className="w-4 h-4 text-[var(--warn)] dark:text-[var(--warn)]" />}
                </span>
                <div className="min-w-0">
                  {item.kind === 'invoice' && (
                    <>
                      <div className="font-semibold text-[var(--text)]">
                        {t.invoicePrefix} <bdi>{item.invoiceNumber}</bdi>
                        {item.status ? (
                          <span className="ml-2 px-2 py-0.5 rounded-full text-xs font-semibold uppercase bg-[var(--elevated)] text-[var(--text)]">
                            {item.status}
                          </span>
                        ) : null}
                      </div>
                      <div className="text-xs text-[var(--muted)] dark:text-[var(--faint)] mt-0.5">
                        {item.dueDate ? words('customerActivityTimeline.due', { at: item.at.slice(0, 10), dueDate: item.dueDate }) : item.at.slice(0, 10)}
                      </div>
                    </>
                  )}
                  {item.kind === 'payment' && (
                    <>
                      <div className="font-semibold text-[var(--text)]">
                        {t.paymentReceived}
                        {item.paymentReference ? <> · <bdi>{item.paymentReference}</bdi></> : null}
                      </div>
                      <div className="text-xs text-[var(--muted)] dark:text-[var(--faint)] mt-0.5">
                        {item.at.slice(0, 10)}
                        {item.paymentMethod ? ` · ${item.paymentMethod.replace('_', ' ')}` : ''}
                      </div>
                    </>
                  )}
                  {item.kind === 'email' && (
                    <>
                      <div className="font-semibold text-[var(--text)]">
                        <bdi>{emailTitle(item, t)}</bdi>
                        {item.emailEvent && item.emailEvent !== 'sent' ? (
                          <span className="ml-2 px-2 py-0.5 rounded-full text-xs font-semibold uppercase bg-[var(--elevated)] text-[var(--text)]">
                            {item.emailEvent}
                          </span>
                        ) : null}
                      </div>
                      {item.emailSubject ? (
                        <div className="text-xs text-[var(--text)] truncate mt-0.5">
                          <bdi>{item.emailSubject}</bdi>
                        </div>
                      ) : null}
                      <div className="text-xs text-[var(--muted)] dark:text-[var(--faint)] mt-0.5">
                        {item.at.slice(0, 10)}
                        {item.emailRecipient ? <> · {t.to} <bdi>{item.emailRecipient}</bdi></> : null}
                      </div>
                    </>
                  )}
                  {item.kind === 'note' && (
                    <>
                      <div className="text-[var(--text)] whitespace-pre-wrap break-words">
                        <bdi>{item.noteText}</bdi>
                      </div>
                      <div className="text-xs text-[var(--muted)] dark:text-[var(--faint)] mt-0.5">
                        {item.at.slice(0, 10)}
                        {item.noteAuthor ? <> · {t.by} <bdi>{item.noteAuthor}</bdi></> : null}
                      </div>
                    </>
                  )}
                </div>
              </div>

              {(item.kind === 'invoice' || item.kind === 'payment') && item.currency && typeof item.amountCents === 'number' ? (
                <div className="text-right shrink-0">
                  <div
                    className={`font-mono font-bold text-sm ${
                      item.kind === 'payment'
                        ? 'text-[var(--pos)]'
                        : 'text-[var(--text)]'
                    }`}
                  >
                    <bdi>{formatCurrency(item.amountCents, item.currency)}</bdi>
                  </div>
                  {item.kind === 'invoice' && typeof item.openCents === 'number' && item.openCents > 0 ? (
                    <div className="text-xs text-[var(--muted)] mt-0.5">
                      {t.open}: <bdi>{formatCurrency(item.openCents, item.currency)}</bdi>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

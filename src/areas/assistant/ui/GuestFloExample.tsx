import React, { useId } from 'react';
import { Sparkles } from 'lucide-react';
import { ASSISTANT_NAME } from '../../../config/assistantIdentity';
import { useAssistantText } from '../../../components/intelligence/assistantText';
import { formatCurrency } from '../../../lib/moneyFormat';
import { useAuthStore } from '../../../stores/useAuthStore';

/** Fixed example for guests: the default sample company's A/R Aging report, with no AI call or server read. */
const CURRENCY = 'USD';
const TOTAL_OWED_CENTS = 1_086_052;
const TOP_CUSTOMER = 'Beacon Market Group 12';
const TOP_CUSTOMER_CENTS = 68_412;
const DRAFT_LINES = [
  { description: 'Precision Valve & Sensor 32', quantity: 4, rateCents: 10_478, amountCents: 41_912 },
  { description: 'Field Calibration Service 5', quantity: 1, rateCents: 26_500, amountCents: 26_500 },
];
const DRAFT_TOTAL_CENTS = 68_412;

function Money({ cents }: { cents: number }) {
  return <bdi dir="auto" style={{ unicodeBidi: 'isolate' }}>{formatCurrency(cents, CURRENCY)}</bdi>;
}

/** What a guest sees on Flo: one written example with the sample books, clearly marked, and a way to sign in. */
export function GuestFloExample({ preservePage = false }: { preservePage?: boolean }) {
  const t = useAssistantText();
  const id = useId();
  const answer = t('Customers owe you {total} in total. {customer} owes the most: {largest}.');
  const [beforeTotal, afterTotal = ''] = answer.split('{total}');
  const [beforeCustomer, afterCustomer = ''] = afterTotal.split('{customer}');
  const [beforeLargest, afterLargest = ''] = afterCustomer.split('{largest}');
  const draftTitle = t('Draft invoice for {customer}');
  const [beforeDraftCustomer, afterDraftCustomer = ''] = draftTitle.split('{customer}');
  const signIn = () => useAuthStore.getState().setIsGuest(false);
  const compact = preservePage;

  return <section data-assistant-exclude data-testid="flo-guest-example" aria-labelledby={`${id}-title`}
    className={compact ? 'space-y-1.5 p-2' : 'mx-auto w-full max-w-4xl space-y-5 p-4 md:p-8'}>
    <div className={`rounded-2xl border border-dashed border-[var(--line)] bg-[var(--panel)] ${compact ? 'p-2' : 'p-4'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span data-testid="flo-guest-example-mark"
          className={`inline-flex items-center gap-1.5 rounded-full border border-[var(--brass-line)] bg-[var(--brass-soft)] font-semibold text-[var(--brass-text)] ${compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'}`}>
          <Sparkles aria-hidden="true" size={14} /> {t('Example')}
        </span>
        <span className={`font-semibold uppercase tracking-wide text-[var(--muted)] ${compact ? 'text-[11px]' : 'text-xs'}`}>{t('Example with the sample books')}</span>
      </div>
      <h1 id={`${id}-title`} className={compact ? 'sr-only' : 'mt-2 text-2xl font-bold text-[var(--text)]'}>{t('Flo · your AI assistant')}</h1>
      <p className={`text-[var(--text)] ${compact ? 'mt-1 text-xs leading-snug' : 'mt-2 text-sm'}`}>{t('This is a written example with the sample books. No AI is used, and nothing is sent to a server.')}</p>
      <div className={`flex flex-wrap items-center gap-2 ${compact ? 'mt-1.5' : 'mt-3'}`}>
        <p className={`text-[var(--muted)] ${compact ? 'text-xs' : 'text-sm'}`}>{t('Sign in to ask about your own books.')}</p>
        <button type="button" onClick={signIn} className="btn-primary min-h-11 rounded-lg px-4 text-sm font-semibold">{t('Sign in')}</button>
      </div>
    </div>

    <div role="group" aria-label={t('Example conversation')} className={compact ? 'space-y-1.5' : 'space-y-3'}>
      <div className="flex justify-end">
        <div className={`max-w-[85%] rounded-2xl rounded-ee-sm bg-[var(--brass)] text-[var(--on-brass)] shadow-sm ${compact ? 'px-3 py-1.5' : 'px-4 py-2.5'}`}>
          <p className="sr-only">{t('You:')}</p>
          <p className={`whitespace-pre-wrap break-words ${compact ? 'text-sm' : ''}`}>{t('Who owes me money?')}</p>
        </div>
      </div>
      <div className={`flex items-start ${compact ? 'gap-2' : 'gap-2.5'}`}>
        <span aria-hidden="true" className={`flex shrink-0 items-center justify-center rounded-full bg-[var(--brass-soft)] font-bold text-[var(--brass-text)] dark:text-[var(--brass-text)] ${compact ? 'mt-0.5 h-7 w-7 text-xs' : 'mt-1 h-8 w-8 text-sm'}`}>{ASSISTANT_NAME[0]}</span>
        <div className={`min-w-0 max-w-[90%] rounded-2xl rounded-es-sm border border-[var(--line)] bg-[var(--surface)] shadow-sm ${compact ? 'px-2.5 py-1.5' : 'px-4 py-3'}`}>
          <div className={`flex flex-wrap items-center gap-2 ${compact ? 'mb-0.5' : 'mb-1'}`}>
            <p className={`font-semibold text-[var(--muted)] ${compact ? 'text-[11px]' : 'text-xs'}`}>{ASSISTANT_NAME}</p>
            <span className={`rounded-full border border-[var(--brass-line)] bg-[var(--brass-soft)] font-semibold text-[var(--brass-text)] ${compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'}`}>{t('Example')}</span>
          </div>
          <p className={`break-words text-[var(--text)] ${compact ? 'text-xs leading-snug' : 'text-sm leading-relaxed'}`}>
            {beforeTotal}<Money cents={TOTAL_OWED_CENTS} />{beforeCustomer}
            <bdi lang="en">{TOP_CUSTOMER}</bdi>{beforeLargest}<Money cents={TOP_CUSTOMER_CENTS} />{afterLargest}
          </p>
          <p className={`text-[var(--muted)] ${compact ? 'mt-0.5 text-[11px] leading-snug' : 'mt-2 text-xs'}`}>{t('Example only. No AI was used. Nothing was sent to a server.')}</p>
        </div>
      </div>
    </div>

    <section data-testid="flo-guest-draft" aria-labelledby={`${id}-draft-title`}
      className={`rounded-2xl border border-[var(--line)] bg-[var(--surface)] shadow-sm ${compact ? 'p-2' : 'p-4'}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id={`${id}-draft-title`} className={`font-bold text-[var(--text)] ${compact ? 'text-sm' : 'text-base'}`}>{t('Prepared draft')}</h2>
        <span className={`rounded-full border border-[var(--warn)]/40 bg-[var(--warn)]/10 font-semibold text-[var(--text)] ${compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'}`}>{t('Example only — cannot be recorded')}</span>
      </div>
      <p className={`text-[var(--text)] ${compact ? 'mt-0.5 text-xs' : 'mt-1 text-sm'}`}>
        {beforeDraftCustomer}<bdi lang="en">{TOP_CUSTOMER}</bdi>{afterDraftCustomer}
      </p>
      <ul className={`divide-y divide-[var(--line)] ${compact ? 'mt-1' : 'mt-3'}`}>
        {DRAFT_LINES.map(line => <li key={line.description} className={`flex items-start justify-between gap-3 ${compact ? 'py-1 text-xs' : 'py-2 text-sm'}`}>
          <span className="min-w-0 text-[var(--text)]">
            <bdi lang="en">{line.description}</bdi>
            <span className={`block text-[var(--muted)] ${compact ? 'text-[11px]' : 'text-xs'}`}>{line.quantity} × <Money cents={line.rateCents} /></span>
          </span>
          <span className="shrink-0 font-mono tabular-nums text-[var(--text)]"><Money cents={line.amountCents} /></span>
        </li>)}
      </ul>
      <p className={`flex items-center justify-between gap-3 border-t border-[var(--line)] font-bold text-[var(--text)] ${compact ? 'mt-0.5 pt-1 text-xs' : 'mt-2 pt-2 text-sm'}`}>
        <span>{t('Total')}</span>
        <span className="font-mono tabular-nums"><Money cents={DRAFT_TOTAL_CENTS} /></span>
      </p>
      <div className={`flex flex-wrap items-center gap-2 ${compact ? 'mt-1.5' : 'mt-3'}`}>
        <button type="button" disabled aria-describedby={`${id}-draft-note`}
          className="min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold opacity-50">{t('Accept')}</button>
        <p id={`${id}-draft-note`} className={`text-[var(--muted)] ${compact ? 'text-[11px] leading-snug' : 'text-xs'}`}>{t('This draft is an example. It cannot be recorded in the sample books.')}</p>
      </div>
    </section>
  </section>;
}

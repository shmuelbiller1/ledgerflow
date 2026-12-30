import React from 'react';
import { booksWords } from '../../../locales/areas/books-words';
import { useArea } from '../../../locales/useArea';
import { formatMoney } from '../../../lib/moneyFormat';
import type { PreviewOutcome, PreviewPosting } from '../domain/postingPreview';

interface PostingPreviewPanelProps {
  posting?: PreviewPosting;
  outcomes?: PreviewOutcome[];
  waiting?: { drafts: number };
  title?: string;
}

/**
 * F-15: the exact posting lines and side effects a test run would save. Lines come from the save
 * path's own preparation, so the account code, side, amount, currency, labels, party and memo match.
 */
export default function PostingPreviewPanel({ posting, outcomes = [], waiting, title }: PostingPreviewPanelProps) {
  const t = useArea(booksWords);
  if (!posting && outcomes.length === 0 && !waiting) return null;
  const money = (cents: number, currency: string) => formatMoney(Math.abs(cents), currency);
  const outcomeText = (outcome: PreviewOutcome): string => {
    switch (outcome.kind) {
      case 'draft': return t('postingPreview.draft');
      case 'held_for_approval': return t('postingPreview.heldForApproval');
      case 'number': return t('postingPreview.number', { number: outcome.number || '' });
      case 'health_warning': return outcome.code === 'over_budget' ? outcome.message : t('postingPreview.healthWarning', { message: outcome.message });
      case 'waiting_drafts': return t('postingPreview.waitingDrafts', { count: outcome.count ?? 0 });
      case 'stock': return t('postingPreview.stock');
      case 'posting': return outcome.message;
      default: return outcome.message;
    }
  };
  return (
    <section className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 space-y-3 text-sm" aria-label={title || t('postingPreview.exactLines')}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="font-semibold text-[var(--text)]">{title || t('postingPreview.exactLines')}</h4>
        <span className="text-xs text-[var(--muted)]">{t('postingPreview.writeNothing')}</span>
      </div>
      {posting && posting.lines.length > 0 && (
        <div className="overflow-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="text-start text-[var(--muted)]">
                <th className="py-1 pe-2 text-start">{t('postingPreview.date')}</th>
                <th className="py-1 pe-2 text-start">{t('postingPreview.account')}</th>
                <th className="py-1 pe-2 text-end">{t('postingPreview.debit')}</th>
                <th className="py-1 pe-2 text-end">{t('postingPreview.credit')}</th>
                <th className="py-1 pe-2 text-start">{t('postingPreview.currency')}</th>
                <th className="py-1 pe-2 text-start">{t('postingPreview.company')}</th>
                <th className="py-1 pe-2 text-start">{t('postingPreview.labels')}</th>
                <th className="py-1 pe-2 text-start">{t('postingPreview.party')}</th>
                <th className="py-1 text-start">{t('postingPreview.memo')}</th>
              </tr>
            </thead>
            <tbody>
              {posting.lines.map((line, index) => (
                <tr key={`${line.accountId}-${index}`} className="border-t border-[var(--line)] align-top">
                  <td className="py-1 pe-2 whitespace-nowrap">{line.date}</td>
                  <td className="py-1 pe-2">{line.accountCode ? `${line.accountCode} ` : ''}{line.accountName || line.accountId}</td>
                  <td className="py-1 pe-2 text-end tabular-nums">{line.debitCents > 0 ? money(line.debitCents, line.currency) : '—'}</td>
                  <td className="py-1 pe-2 text-end tabular-nums">{line.creditCents > 0 ? money(line.creditCents, line.currency) : '—'}</td>
                  <td className="py-1 pe-2">{line.currency}</td>
                  <td className="py-1 pe-2">{line.company || '—'}</td>
                  <td className="py-1 pe-2">{line.labelText || '—'}</td>
                  <td className="py-1 pe-2">{line.party?.name || line.partyId || '—'}</td>
                  <td className="py-1">{line.memo || '—'}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-[var(--line)] font-semibold">
                <td className="py-1 pe-2" colSpan={2}>{t('postingPreview.amount')}</td>
                <td className="py-1 pe-2 text-end tabular-nums">{money(posting.debitTotalCents, posting.currency)}</td>
                <td className="py-1 pe-2 text-end tabular-nums">{money(posting.creditTotalCents, posting.currency)}</td>
                <td className="py-1 pe-2" colSpan={5}>{posting.balanced ? t('postingPreview.balanced') : t('postingPreview.doesNotBalance')}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {posting && posting.lines.length === 0 && <p className="text-xs text-[var(--muted)]">{t('postingPreview.noLines')}</p>}
      {posting && posting.problems.length > 0 && (
        <ul className="list-disc ps-5 text-xs text-[var(--neg)]" role="status">
          {posting.problems.map((problem, index) => <li key={index}>{problem}</li>)}
        </ul>
      )}
      {outcomes.length > 0 && (
        <div className="space-y-1">
          <h5 className="text-xs font-semibold text-[var(--muted)]">{t('postingPreview.posting')}</h5>
          <ul className="list-disc ps-5 text-xs text-[var(--text)]">
            {outcomes.map((outcome, index) => <li key={`${outcome.kind}-${index}`}>{outcomeText(outcome)}</li>)}
          </ul>
        </div>
      )}
      {waiting && waiting.drafts > 0 && (
        <p className="text-xs text-[var(--muted)]">{t('postingPreview.waitingDrafts', { count: waiting.drafts })}</p>
      )}
    </section>
  );
}

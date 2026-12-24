import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { currentCreditLimitRefusal, reportCreditLimitRefusal, subscribeCreditLimitRefusal } from '../../lib/creditLimitPrompt';
import { salesWords } from '../../locales/areas/sales';
import { useArea } from '../../locales/useArea';

/**
 * EG-5: the server refused to issue the invoice over the customer's credit limit. Its words are shown; an owner or
 * accountant (the server says who may) can issue it anyway with a reason, which resends the save with the override.
 */
export default function CreditLimitRefusalPanel({ onIssueAnyway, busy }: { onIssueAnyway: (reason: string) => void; busy?: boolean }) {
  const t = useArea(salesWords);
  const refusal = useSyncExternalStore(subscribeCreditLimitRefusal, currentCreditLimitRefusal);
  const [reason, setReason] = useState('');
  useEffect(() => { reportCreditLimitRefusal(null); return () => reportCreditLimitRefusal(null); }, []); // a refusal belongs to this form
  if (!refusal) return null;
  return (
    <div role="alert" className="rounded-lg border border-[var(--neg)]/30 bg-[var(--neg)]/10 p-3 text-sm space-y-2">
      <p className="font-semibold text-[var(--neg)]">{refusal.message}</p>
      {refusal.canOverride ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex-1 min-w-[12rem] text-xs text-[var(--muted)]">
            {t('creditLimitRefusalPanel.reasonIssuingOverLimit')}
            <input aria-label={t('creditLimitRefusalPanel.reasonIssuingOverLimit')} value={reason} onChange={e => setReason(e.target.value)} required
              className="input-field mt-1 w-full rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm text-[var(--text)]" />
          </label>
          <button type="button" disabled={busy || !reason.trim()} onClick={() => onIssueAnyway(reason.trim())}
            className="rounded bg-[var(--neg)] px-3 py-1.5 text-xs font-bold text-[var(--on-neg)] disabled:opacity-50">{t('creditLimitRefusalPanel.issueAnyway')}</button>
        </div>
      ) : <p className="text-xs text-[var(--muted)]">{t('creditLimitRefusalPanel.onlyOwnerAccountantCanIssue')}</p>}
    </div>
  );
}

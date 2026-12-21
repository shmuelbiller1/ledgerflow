import React, { useId, useState } from 'react';

/**
 * P-1: Approve / Reject on the bill page for a bill held over the approval limit.
 *
 * The screen only drives the decision; the server (billApprovalGuard, G-19/#978) decides whether this
 * person may make it, refuses the person who entered the bill when someone else can approve, and writes
 * the approval record. A refusal is already explained in plain words by the save itself (errorRemedies);
 * here the panel also says, in place, that nothing changed, so the bill visibly stays as it was.
 *
 * Reject needs a reason: the vendor's bill goes back to whoever entered it, and they need to know why.
 */
export interface BillApprovalDecisionProps {
  billLabel: string;
  language: 'en' | 'he';
  /** Sends the decision; resolves `true` when the server saved it. */
  onDecide: (decision: 'approved' | 'rejected', reason?: string) => Promise<boolean>;
}

const COPY = {
  en: {
    heading: 'Decide this bill',
    approve: 'Approve',
    reject: 'Reject',
    reasonLabel: 'Why is it rejected?',
    reasonHint: 'The person who entered the bill sees this reason.',
    reasonMissing: 'Write a reason before rejecting the bill.',
    confirmReject: 'Reject with this reason',
    cancel: 'Cancel',
    sending: 'Saving the decision…',
    notChanged: 'Nothing changed: the bill is still waiting for approval.',
  },
  he: {
    heading: 'החלטה על החשבונית',
    approve: 'אישור',
    reject: 'דחייה',
    reasonLabel: 'מדוע היא נדחית?',
    reasonHint: 'מי שהזין את החשבונית יראה את הסיבה.',
    reasonMissing: 'כתבו סיבה לפני דחיית החשבונית.',
    confirmReject: 'דחייה עם הסיבה הזו',
    cancel: 'ביטול',
    sending: 'שומר את ההחלטה…',
    notChanged: 'דבר לא השתנה: החשבונית עדיין ממתינה לאישור.',
  },
} as const;

export function BillApprovalDecision({ billLabel, language, onDecide }: BillApprovalDecisionProps) {
  const copy = COPY[language] || COPY.en;
  const reasonId = useId();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);

  const send = async (decision: 'approved' | 'rejected', why?: string) => {
    if (busy) return;
    setBusy(true);
    setRefused(false);
    try {
      const saved = await onDecide(decision, why);
      if (saved) {
        setRejecting(false);
        setReason('');
      } else {
        setRefused(true);
      }
    } finally {
      setBusy(false);
    }
  };

  const confirmReject = () => {
    const why = reason.trim();
    if (!why) {
      setReasonError(true);
      return;
    }
    void send('rejected', why);
  };

  return (
    <section aria-label={`${copy.heading}: ${billLabel}`} data-testid="bill-approval-decision"
      className="p-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] space-y-3">
      <h2 className="text-sm font-bold text-[var(--text)]">{copy.heading}</h2>
      {!rejecting ? (
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <button type="button" disabled={busy} onClick={() => void send('approved')}
            className="min-h-11 px-4 py-2 rounded-xl bg-[var(--pos)] text-[var(--on-pos)] text-sm font-semibold hover:bg-[var(--pos)] disabled:opacity-60">
            {copy.approve}
          </button>
          <button type="button" disabled={busy} onClick={() => { setRejecting(true); setRefused(false); }}
            className="min-h-11 px-4 py-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] text-sm font-semibold text-[var(--neg)] hover:bg-[var(--neg)]/10 dark:hover:bg-[var(--neg)]/30 disabled:opacity-60">
            {copy.reject}
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <label htmlFor={reasonId} className="block text-xs font-semibold text-[var(--text)]">{copy.reasonLabel}</label>
          <textarea id={reasonId} value={reason} rows={2} maxLength={500}
            aria-describedby={`${reasonId}-hint`} aria-invalid={reasonError || undefined}
            onChange={e => { setReason(e.target.value); if (e.target.value.trim()) setReasonError(false); }}
            className="input-field w-full px-3 py-2 text-sm rounded-xl border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
          <p id={`${reasonId}-hint`} className={`text-xs ${reasonError ? 'text-[var(--neg)]' : 'text-[var(--muted)]'}`}
            role={reasonError ? 'alert' : undefined}>
            {reasonError ? copy.reasonMissing : copy.reasonHint}
          </p>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            <button type="button" disabled={busy} onClick={confirmReject}
              className="min-h-11 px-4 py-2 rounded-xl border border-[var(--neg)]/30 dark:border-[var(--neg)]/30 text-sm font-semibold text-[var(--neg)] hover:bg-[var(--neg)]/10 dark:hover:bg-[var(--neg)]/30 disabled:opacity-60">
              {copy.confirmReject}
            </button>
            <button type="button" disabled={busy} onClick={() => { setRejecting(false); setReasonError(false); }}
              className="min-h-11 px-4 py-2 rounded-xl border border-[var(--line)] text-sm font-semibold text-[var(--text)] hover:bg-[var(--elevated)] disabled:opacity-60">
              {copy.cancel}
            </button>
          </div>
        </div>
      )}
      {busy && <p role="status" className="text-xs text-[var(--muted)]">{copy.sending}</p>}
      {refused && !busy && <p role="status" className="text-xs font-semibold text-[var(--text)]">{copy.notChanged}</p>}
    </section>
  );
}

export default BillApprovalDecision;

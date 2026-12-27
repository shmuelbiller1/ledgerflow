import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { commonWords } from '../../locales/areas/common';

import { purchases } from '../../locales/areas/purchases';
import { useArea } from '../../locales/useArea';

/**
 * P-1: Approve / Reject on the bill page for a bill held over the approval limit.
 *
 * The screen only drives the decision; the server (billApprovalGuard, G-19/#978) decides whether this
 * person may make it, refuses the person who entered the bill when someone else can approve, and writes
 * the approval record. A refusal is already explained in plain words by the save itself (errorRemedies);
 * here the panel also says, in place, that nothing changed, so the bill visibly stays as it was.
 *
 * Reject needs a reason: the vendor's bill goes back to whoever entered it, and they need to know why.
 *
 * The words are rows of the text table (`src/locales/en/purchases.json`, `he/purchases.json`), reached
 * through `useArea` — this file was the worked example for I18N-1 and holds no text of its own.
 */
export interface BillApprovalDecisionProps {
  billLabel: string;
  /** Sends the decision; resolves `true` when the server saved it. */
  onDecide: (decision: 'approved' | 'rejected', reason?: string) => Promise<boolean>;
}

export function BillApprovalDecision({ billLabel, onDecide }: BillApprovalDecisionProps) {
  const t = useArea(purchases);
  const reasonId = useId();
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);

  useLayoutEffect(() => {
    if (rejecting) reasonRef.current?.focus();
  }, [rejecting]);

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
    <section aria-label={`${t('billApproval.heading')}: ${billLabel}`} data-testid="bill-approval-decision"
      className="p-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] space-y-3">
      <h2 className="text-sm font-bold text-[var(--text)]">{t('billApproval.heading')}</h2>
      {!rejecting ? (
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <button type="button" disabled={busy} aria-busy={busy} onClick={() => void send('approved')}
            className="btn-primary">
            {t('billApproval.approve')}
          {busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
          <button type="button" disabled={busy} aria-busy={busy} onClick={() => { setRejecting(true); setRefused(false); }}
            className="btn-danger">
            {t('billApproval.reject')}
          {busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
        </div>
      ) : (
        <div className="space-y-2">
          <label htmlFor={reasonId} className="block text-xs font-semibold text-[var(--text)]">{t('billApproval.reasonLabel')}</label>
          <textarea id={reasonId} ref={reasonRef} value={reason} rows={2} maxLength={500}
            aria-describedby={`${reasonId}-hint`} aria-invalid={reasonError || undefined}
            onChange={e => { setReason(e.target.value); if (e.target.value.trim()) setReasonError(false); }}
            className="input-field w-full px-3 py-2 text-sm rounded-xl border border-[var(--line)] bg-[var(--panel)] text-[var(--text)]" />
          <p id={`${reasonId}-hint`} className={`text-xs ${reasonError ? 'text-[var(--neg)]' : 'text-[var(--muted)]'}`}
            role={reasonError ? 'alert' : undefined}>
            {reasonError ? t('billApproval.reasonMissing') : t('billApproval.reasonHint')}
          </p>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            <button type="button" disabled={busy} aria-busy={busy} onClick={confirmReject}
              className="btn-danger">
              {t('billApproval.confirmReject')}
            {busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
            <button type="button" disabled={busy} aria-busy={busy} onClick={() => { setRejecting(false); setReasonError(false); }}
              className="btn-tonal">
              {t('billApproval.cancel')}
            {busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
          </div>
        </div>
      )}
      {busy && <p role="status" className="text-xs text-[var(--muted)]">{t('billApproval.sending')}</p>}
      {refused && !busy && <p role="status" className="text-xs font-semibold text-[var(--text)]">{t('billApproval.notChanged')}</p>}
    </section>
  );
}

export default BillApprovalDecision;

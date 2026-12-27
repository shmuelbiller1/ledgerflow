import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { numberedLines } from '../../areas/platform/domain/numberedLines';
import { formatCurrency } from '../../lib/moneyFormat';
import { useDialog } from '../../hooks/useDialog';
import type { useUiLanguage } from '../../lib/i18n/useUiLanguage';
import type { ReviewStep, StepPreview } from '../../lib/sandboxReviewContract';
import { assistantDate, useAssistantText, type AssistantString } from '../intelligence/assistantText';

const button = 'btn-tonal text-xs min-h-9 px-2.5';
const primary = 'btn-primary text-sm';

/** A-285: one step as it would be recorded; useDialog keeps Tab inside, closes on Escape and gives focus back. */
export function StepPreviewDialog({ step, accountName, stateLabel, currency, language, onClose }: { step: ReviewStep; accountName: (line: { accountId: string; accountName?: string }) => string; stateLabel: AssistantString; currency: string; language: ReturnType<typeof useUiLanguage>; onClose: () => void }) {
  const t = useAssistantText();
  const { dialogProps, titleId } = useDialog(onClose);
  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="max-w-lg w-full max-h-[85vh] overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
        <h3 id={titleId} className="font-semibold text-[var(--text)]">{step.position}. {step.preview.title}</h3>
        <p className="text-xs text-[var(--muted)]">{step.command}{step.preview.effectiveDate ? ` · ${assistantDate(step.preview.effectiveDate, language)}` : ''} · {t(stateLabel)}</p>
        {step.preview.lines.length > 0 && <ul className="text-sm text-[var(--text)] list-disc ps-5">{numberedLines(step.preview.lines).map(({ key, line }) => <li key={key}>{line}</li>)}</ul>}
        {step.preview.accounts && step.preview.accounts.length > 0 && (
          <ul className="text-sm text-[var(--text)] space-y-1">
            {step.preview.accounts.map(line => <li key={`${line.accountId}:${line.amountCents}:${line.description ?? ''}`} className="flex justify-between gap-2"><bdi>{accountName(line)}</bdi><span className="tabular-nums">{formatCurrency(line.amountCents, currency)}</span></li>)}
          </ul>
        )}
        {step.failureReason && <p className="text-xs text-[var(--neg)]">{step.failureReason}</p>}
        <div className="flex justify-end">
          <button type="button" className={button} onClick={onClose}>{t('Close')}</button>
        </div>
      </div>
    </div>
  );
}

/** The second question for a high-risk step (SANDBOX_HIGH_RISK_CONFIRM); focus starts on "Keep in the draft". */
export function HighRiskDialog({ preview, busy, onKeep, onApply }: { preview: StepPreview; busy: boolean; onKeep: () => void; onApply: () => void }) {
  const t = useAssistantText();
  const { dialogProps, titleId } = useDialog(onKeep);
  return (
    <div {...dialogProps} role="alertdialog" aria-describedby="sandbox-confirm-body" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="max-w-lg w-full max-h-[85vh] overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
        <h3 id={titleId} className="font-semibold text-[var(--text)] flex items-center gap-2"><AlertTriangle className="w-4 h-4 text-[var(--warn)]" aria-hidden="true" />{t('This step is high-risk')}</h3>
        <div id="sandbox-confirm-body" className="text-sm text-[var(--text)] space-y-1">
          <p className="font-medium">{preview.title}</p>
          <ul className="list-disc ps-5">{numberedLines(preview.lines).map(({ key, line }) => <li key={key}>{line}</li>)}</ul>
          <p className="text-[var(--muted)]">{t('It is applied on its own, and only after you confirm it here.')}</p>
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className={button} onClick={onKeep}>{t('Keep in the draft')}</button>
          <button type="button" className={primary} disabled={busy} onClick={onApply}>{t('Apply this step')}</button>
        </div>
      </div>
    </div>
  );
}

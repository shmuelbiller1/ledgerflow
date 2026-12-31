import React, { useEffect, useRef } from 'react';
import { ArrowLeft, Check, Copy } from 'lucide-react';
import { copyWithFeedback } from '../../lib/clipboard';
import { cn } from '../../lib/utils';
import { commonWords } from '../../locales/areas/common';
import { useArea } from '../../locales/useArea';

export interface RecordStep {
  id: string;
  label: string;
  done: boolean;
  current: boolean;
}

export interface RecordMetric {
  id: string;
  label: string;
  value: React.ReactNode;
  tone?: 'default' | 'positive' | 'warning' | 'danger';
  hint?: string;
}

export interface RecordNextAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
}

export interface RecordPageProps {
  backLabel: string;
  onBack: () => void;
  focusKey?: string;
  dir?: 'ltr' | 'rtl' | 'auto';
  lang?: string;
  title: string;
  /** the number of the document, with a button that copies it (P2-57) */
  copyNumber?: string;
  subtitle?: React.ReactNode;
  badge?: React.ReactNode;
  steps?: RecordStep[];
  nextStepAction?: RecordNextAction;
  secondaryActions?: React.ReactNode;
  banner?: React.ReactNode;
  metrics?: RecordMetric[];
  details?: React.ReactNode;
  children?: React.ReactNode;
  related?: React.ReactNode;
  attachments?: React.ReactNode;
  notes?: React.ReactNode;
  history?: React.ReactNode;
}

const METRIC_TONE: Record<NonNullable<RecordMetric['tone']>, string> = {
  default: 'text-[var(--text)]',
  positive: 'text-[var(--pos)]',
  warning: 'text-[var(--warn)] dark:text-[var(--warn)]',
  danger: 'text-[var(--neg)]',
};

/**
 * Shared single-record page layout (UI-2 Part 2): back navigation, header, U-9 step path
 * with a single primary next-step CTA, inline-editable fields, related records, files, notes,
 * and audit history.
 */
export function RecordPage({
  backLabel,
  onBack,
  focusKey,
  dir,
  lang,
  title,
  copyNumber,
  subtitle,
  badge,
  steps,
  nextStepAction,
  secondaryActions,
  banner,
  metrics,
  details,
  children,
  related,
  attachments,
  notes,
  history,
}: RecordPageProps) {
  const t = useArea(commonWords);
  const backRef = useRef<HTMLButtonElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    backRef.current?.focus();
  }, [focusKey]);

  useEffect(() => {
    // The list is replaced by this page. Listen after child handlers so an inline editor
    // can cancel a draft (or a nested dialog can close) before Escape goes Back.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented ||
        !(event.target instanceof Node) || !pageRef.current?.contains(event.target)) return;
      event.preventDefault();
      onBack();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onBack]);

  return (
    <div ref={pageRef} dir={dir} lang={lang} className="w-full max-w-6xl mx-auto space-y-6 p-4 sm:p-6 lg:p-8 text-[var(--text)]">
      <div>
        <button
          ref={backRef}
          type="button"
          onClick={onBack}
          className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance mb-3"
        >
          <ArrowLeft aria-hidden="true" size={16} />
          <span>{backLabel}</span>
        </button>

        <div className="flex flex-col lg:flex-row lg:flex-wrap lg:items-start lg:justify-between gap-4">
          <div className="space-y-1.5 min-w-0 lg:shrink-0 lg:max-w-full">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text)]"><bdi>{title}</bdi></h1>
              {copyNumber && (
                <button type="button" data-print-hide onClick={() => void copyWithFeedback(copyNumber, t('recordPage.copied'))}
                  aria-label={t('recordPage.copy', { value: copyNumber })} title={t('recordPage.copy', { value: copyNumber })}
                  className="btn-icon inline-flex min-h-11 min-w-11 items-center justify-center text-[var(--muted)] hover:text-[var(--text)]">
                  <Copy aria-hidden="true" size={16} />
                </button>
              )}
              {badge}
            </div>
            {subtitle && (
              <div className="text-sm text-[var(--muted)]">{subtitle}</div>
            )}
          </div>

          {(nextStepAction || secondaryActions) && (
            <div data-print-hide className="flex flex-wrap items-center gap-2 shrink-0 max-w-full">
              {secondaryActions}
              {nextStepAction && (
                <button
                  type="button"
                  onClick={nextStepAction.onClick}
                  disabled={nextStepAction.disabled}
                  title={nextStepAction.title}
                  className="inline-flex min-h-11 items-center gap-2 px-4 py-2 rounded-xl bg-[var(--text)] text-[var(--surface)] text-xs font-bold hover:opacity-90 disabled:opacity-50 transition-opacity shadow-sm cursor-pointer"
                >
                  {nextStepAction.label}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {steps && steps.length > 0 && (
        <nav aria-label={t('recordPage.recordProgress')} className="p-4 rounded-2xl border border-[var(--line)] bg-[var(--panel)]">
          <ol className="flex flex-wrap items-center gap-2 sm:gap-4">
            {steps.map((step, index) => (
              <li key={step.id} className="flex items-center gap-2" aria-current={step.current ? 'step' : undefined}>
                <span
                  className={cn(
                    'w-6 h-6 rounded-full inline-flex items-center justify-center text-xs font-bold border',
                    step.done && 'bg-[var(--pos)] text-[var(--on-pos)] border-[var(--pos)]/30',
                    !step.done && step.current && 'bg-[var(--brass)] text-[var(--on-brass)] border-[var(--brass)]',
                    !step.done && !step.current && 'bg-[var(--surface)] text-[var(--muted)] border-[var(--line)]',
                  )}
                >
                  {step.done ? <Check aria-hidden="true" size={13} /> : index + 1}
                </span>
                <span
                  className={cn(
                    'text-xs font-semibold',
                    step.current || step.done ? 'text-[var(--text)]' : 'text-[var(--muted)]',
                  )}
                >
                  {step.label}
                </span>
                {index < steps.length - 1 && (
                  <span aria-hidden="true" className="text-[var(--muted)] px-1">→</span>
                )}
              </li>
            ))}
          </ol>
        </nav>
      )}

      {banner}

      {metrics && metrics.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {metrics.map(metric => (
            <div key={metric.id} className="p-4 rounded-2xl border border-[var(--line)] bg-[var(--panel)]">
              <p className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">{metric.label}</p>
              <div className={cn('mt-1.5 text-xl font-mono font-bold tabular-nums', METRIC_TONE[metric.tone || 'default'])}>
                {metric.value}
              </div>
              {metric.hint && <p className="mt-1 text-xs text-[var(--muted)]">{metric.hint}</p>}
            </div>
          ))}
        </div>
      )}

      {details && (
        <section aria-label={t('recordPage.recordDetails')} className="p-5 rounded-2xl border border-[var(--line)] bg-[var(--surface)]">
          {details}
        </section>
      )}

      {children}

      {related && (
        <section aria-label={t('recordPage.relatedRecords')} className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {related}
        </section>
      )}

      {(attachments || notes) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {attachments && (
            <div className="p-5 rounded-2xl border border-[var(--line)] bg-[var(--surface)]">
              {attachments}
            </div>
          )}
          {notes && (
            <div className="p-5 rounded-2xl border border-[var(--line)] bg-[var(--surface)]">
              {notes}
            </div>
          )}
        </div>
      )}

      {history && (
        <section aria-label={t('recordPage.recordHistory')} className="p-5 rounded-2xl border border-[var(--line)] bg-[var(--surface)]">
          {history}
        </section>
      )}
    </div>
  );
}

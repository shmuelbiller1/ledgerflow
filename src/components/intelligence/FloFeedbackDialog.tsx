import React, { useEffect, useId, useState } from 'react';
import { ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { useAssistantText } from './assistantText';
import { useUiLanguage } from '../../lib/i18n/useUiLanguage';
import { runCommand } from '../../lib/runCommand';
import { useGuardedClose } from '../../hooks/useUnsavedChangesGuard';
import type { FloContentSharingPolicy } from '../../lib/floQuality/feedback';

/**
 * FLO-Q Phase 2: the rating dialog.
 *
 * A thumb alone needs nothing else. Anything richer is a choice: the eleven accounting categories, a
 * note in the person's own words, and separately ticked content boxes. Content boxes are disabled when
 * the workspace policy or this person's role cannot disclose books externally, and the dialog says why.
 * Nothing is sent until Send is pressed.
 */
interface FeedbackCategory { id: string; label: string; he: string }

interface OptionsResponse {
  categories: FeedbackCategory[];
  decision: { allowed: boolean; reason: string; policy: FloContentSharingPolicy };
  retention: { en: { training: string; retention: string }; he: { training: string; retention: string } };
  plan: 'free' | 'paid';
  diagnosticsPreference: 'on' | 'off' | 'default';
  explanation: { en: string; he: string };
}

interface SubmitResponse {
  feedbackId: string;
  ticketId?: string;
  reference?: string;
}

export interface FloFeedbackDialogProps {
  workspaceId: string;
  executionId: string;
  rating: 'up' | 'down';
  question?: string;
  answer: string;
  onClose: () => void;
  onSubmitted?: (rating: 'up' | 'down') => void;
}

const checkbox = 'mt-0.5 h-4 w-4 rounded border-[var(--line)] text-indigo-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500';

export function FloFeedbackDialog({ workspaceId, executionId, rating, question, answer, onClose, onSubmitted }: FloFeedbackDialogProps) {
  const t = useAssistantText();
  const language = useUiLanguage();
  const titleId = useId();
  const [chosen, setChosen] = useState<'up' | 'down'>(rating);
  const [categories, setCategories] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [options, setOptions] = useState<OptionsResponse | null>(null);
  const [share, setShare] = useState({ diagnostics: true, questionAndAnswer: false, previousMessages: false, selectedAccountingDetails: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState<SubmitResponse | null>(null);

  // A half-written report is a draft: leaving asks first, so the note and the ticked boxes are not lost.
  const dirty = !sent && (chosen !== rating || categories.length > 0 || note.trim().length > 0
    || share.questionAndAnswer || share.previousMessages || share.selectedAccountingDetails);
  const close = useGuardedClose(dirty, 'report', onClose);

  useEffect(() => {
    let alive = true;
    runCommand<OptionsResponse>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/flo/feedback/options` })
      .then(data => { if (alive) setOptions(data); })
      .catch(() => { /* the dialog still works with the rating alone */ });
    return () => { alive = false; };
  }, [workspaceId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const allowed = options?.decision.allowed ?? false;
  const reason = options
    ? (language === 'he' ? options.explanation.he : options.explanation.en)
    : '';

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const sharedText = share.questionAndAnswer
        ? { questionAndAnswer: { question: question ?? '', answer } }
        : undefined;
      const response = await runCommand<SubmitResponse>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/flo/feedback`,
        method: 'POST',
        body: {
          executionId, rating: chosen,
          ...(chosen === 'down' && categories.length ? { categories } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
          share,
          ...(sharedText ? { sharedText } : {}),
        },
      });
      setSent(response);
      onSubmitted?.(chosen);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('The feedback could not be sent.'));
    } finally { setBusy(false); }
  };

  return <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4">
    <button type="button" aria-label={t('Close')} onClick={close} className="absolute inset-0 h-full w-full" />
    <div className="relative max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-t-2xl bg-[var(--surface)] p-4 shadow-xl sm:rounded-2xl sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <h2 id={titleId} className="text-lg font-semibold text-[var(--text)]">{sent ? t('Thank you') : t('How was this answer?')}</h2>
        <button type="button" onClick={close} aria-label={t('Close')} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--elevated)]">
          <X aria-hidden="true" size={18} />
        </button>
      </div>

      {sent ? <div className="mt-3 space-y-3 text-sm">
        <p className="text-[var(--text)]">{sent.reference ? `${t('Your report was sent. Reference:')} ${sent.reference}` : t('Your rating was saved. Thank you.')}</p>
        {sent.reference && <p className="text-[var(--muted)]">{t('We may reply in the support case. Only what you ticked was sent.')}</p>}
        <button type="button" onClick={close} className="min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold text-[var(--text)] hover:bg-[var(--elevated)]">{t('Done')}</button>
      </div> : <>
        <div className="mt-3 flex gap-2" role="group" aria-label={t('Rating')}>
          {(['up', 'down'] as const).map(value => <button key={value} type="button" aria-pressed={chosen === value} onClick={() => setChosen(value)}
            className={`option-state inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 text-sm ${chosen === value ? 'border-indigo-500 bg-indigo-50 text-indigo-900 dark:bg-indigo-950 dark:text-indigo-100' : 'border-[var(--line)] text-[var(--text)] hover:bg-[var(--elevated)]'}`}>
            {value === 'up' ? <ThumbsUp aria-hidden="true" size={16} /> : <ThumbsDown aria-hidden="true" size={16} />}
            {value === 'up' ? t('Helpful') : t('Not helpful')}
          </button>)}
        </div>

        {chosen === 'down' && <>
          <fieldset className="mt-4">
            <legend className="text-sm font-semibold text-[var(--text)]">{t('What went wrong?')}</legend>
            <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
              {(options?.categories ?? []).map(category => <label key={category.id} className="flex items-start gap-2 text-sm text-[var(--text)]">
                <input type="checkbox" className={checkbox} checked={categories.includes(category.id)}
                  onChange={event => setCategories(previous => event.target.checked ? [...previous, category.id] : previous.filter(id => id !== category.id))} />
                <span>{language === 'he' ? category.he : category.label}</span>
              </label>)}
            </div>
          </fieldset>
          <label className="mt-4 block text-sm font-semibold text-[var(--text)]">{t('Anything else? (optional)')}
            <textarea value={note} onChange={event => setNote(event.target.value.slice(0, 2000))} rows={3}
              className="mt-1 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 text-sm" />
          </label>
        </>}

        <fieldset className="mt-4">
          <legend className="text-sm font-semibold text-[var(--text)]">{t('What may support see?')}</legend>
          {!allowed && <p className="mt-1 text-xs text-amber-800 dark:text-amber-200">{t('This workspace does not allow sharing book content with support.')}</p>}
          {allowed && reason && <p className="mt-1 text-xs text-[var(--muted)]">{reason}</p>}
          <label className="mt-2 flex items-start gap-2 text-sm text-[var(--text)]">
            <input type="checkbox" className={checkbox} checked={share.diagnostics}
              onChange={event => setShare(previous => ({ ...previous, diagnostics: event.target.checked }))} />
            <span>{t('Technical details (model, timings, checks — no book content)')}</span>
          </label>
          <label className={`mt-2 flex items-start gap-2 text-sm ${allowed ? 'text-[var(--text)]' : 'text-[var(--muted)]'}`}>
            <input type="checkbox" className={checkbox} checked={share.questionAndAnswer} disabled={!allowed}
              onChange={event => setShare(previous => ({ ...previous, questionAndAnswer: event.target.checked }))} />
            <span>{t('Your question and Flo’s answer (cleaned before it is sent)')}</span>
          </label>
          {share.questionAndAnswer && <div className="mt-2 rounded-lg border border-[var(--line)] bg-[var(--elevated)] p-2 text-xs text-[var(--muted)]">
            <p className="font-semibold">{t('Preview (cleaned on the server before storage)')}</p>
            <p className="mt-1 whitespace-pre-wrap break-words">{question ? `${t('You:')} ${question}\n` : ''}{`${t('Flo:')} ${answer}`}</p>
          </div>}
        </fieldset>

        {options && <p className="mt-3 text-xs text-[var(--muted)]">{language === 'he' ? options.retention.he.retention : options.retention.en.retention}</p>}
        <p className="mt-1 text-xs text-[var(--muted)]">{language === 'he' ? options?.retention.he.training : options?.retention.en.training}</p>

        {error && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{error}</p>}
        <div className="mt-4 flex items-center justify-end gap-2">
          <button type="button" onClick={close} className="min-h-11 rounded-lg px-3 text-sm text-[var(--muted)] hover:bg-[var(--elevated)]">{t('Cancel')}</button>
          <button type="button" onClick={() => void submit()} disabled={busy} className="min-h-11 rounded-lg bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-60">
            {busy ? t('Sending…') : t('Send')}
          </button>
        </div>
      </>}
    </div>
  </div>;
}

import React, { useEffect, useRef, useState } from 'react';
import { commonWords } from '../../locales/areas/common';

import { Check, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { useAssistantText } from './assistantText';
import { useUiLanguage } from '../../lib/i18n/useUiLanguage';
import { runCommand } from '../../lib/runCommand';
import { useGuardedClose } from '../../hooks/useUnsavedChangesGuard';
import { useDialog } from '../../hooks/useDialog';
import type { FloContentSharingPolicy } from '../../lib/floQuality/feedback';
import { intelligenceWords } from '../../locales/areas/intelligence';
import { useArea } from '../../locales/useArea';
import { localized, type Language } from '../../locales/config';

/**
 * FLO-Q Phase 2: the rating dialog.
 *
 * A thumb alone needs nothing else. Anything richer is a choice: the eleven accounting categories, a
 * note in the person's own words, and separately ticked content boxes. Content boxes are disabled when
 * the workspace policy or this person's role cannot disclose books externally, and the dialog says why.
 * Nothing is sent until Send is pressed.
 */
interface FeedbackCategory { id: string; label: string; he: string; es: string }

interface RetentionNotice {
  metadata: string; cleaned: string; support: string; never: string; training: string;
}

interface OptionsResponse {
  categories: FeedbackCategory[];
  decision: { allowed: boolean; reason: string; policy: FloContentSharingPolicy };
  retention: Record<Language, RetentionNotice>;
  plan: 'free' | 'paid';
  diagnosticsPreference: 'on' | 'off' | 'default';
  explanation: Record<Language, string>;
}

interface SubmitResponse {
  feedbackId: string;
  ticketId?: string;
  reference?: string;
}

interface PreviewResponse {
  share: { diagnostics: boolean; questionAndAnswer: boolean; previousMessages: boolean; selectedAccountingDetails: boolean };
  decision: { allowed: boolean; reason: string; policy: FloContentSharingPolicy };
  preview: {
    items: Array<{ label: string; detail: string; included: boolean }>;
    cleanedText?: string;
    retention: string[];
    sending: boolean;
  };
  cleaned: Record<string, string | undefined>;
}

export interface FloFeedbackDialogProps {
  workspaceId: string;
  executionId: string;
  rating: 'up' | 'down';
  question?: string;
  answer: string;
  previousMessages?: Array<{ role: 'person' | 'flo'; text: string }>;
  accountingDetails?: Record<string, string | number | boolean | null>;
  onClose: () => void;
  onSubmitted?: (rating: 'up' | 'down') => void;
}

/** A 44 px touch target around the visual 20 px box, so a phone tap hits the control reliably. */
function TickBox({ checked, disabled = false, onChange }: { checked: boolean; disabled?: boolean; onChange: (next: boolean) => void }) {
  return <span className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center">
    <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)}
      className="peer absolute inset-0 m-0 h-11 w-11 cursor-pointer opacity-0 disabled:cursor-not-allowed" />
    <span aria-hidden="true" className="flex h-5 w-5 items-center justify-center rounded border border-[var(--line)] bg-[var(--surface)] peer-checked:border-[var(--brass)] peer-checked:bg-[var(--brass)] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--brass)]">
      {checked && <Check size={14} className="text-[var(--on-brass)]" />}
    </span>
  </span>;
}

const PREVIOUS_MESSAGES_MAX = 40;
const PREVIOUS_MESSAGE_CHARS_MAX = 8000;

export function FloFeedbackDialog({ workspaceId, executionId, rating, question, answer, previousMessages, accountingDetails, onClose, onSubmitted }: FloFeedbackDialogProps) {
  const words = useArea(intelligenceWords);
  const t = useAssistantText();
  const language = useUiLanguage();
  const [chosen, setChosen] = useState<'up' | 'down'>(rating);
  const [categories, setCategories] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [options, setOptions] = useState<OptionsResponse | null>(null);
  const [share, setShare] = useState({ diagnostics: true, questionAndAnswer: false, previousMessages: false, selectedAccountingDetails: false });
  const [busy, setBusy] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [error, setError] = useState('');
  const [sent, setSent] = useState<SubmitResponse | null>(null);
  const previewRevision = useRef(0);
  const allPreviousMessages = previousMessages ?? [];
  const boundedPreviousMessages = allPreviousMessages.slice(-PREVIOUS_MESSAGES_MAX)
    .map(message => ({ ...message, text: message.text.slice(0, PREVIOUS_MESSAGE_CHARS_MAX) }));
  const omittedPreviousCount = Math.max(0, allPreviousMessages.length - PREVIOUS_MESSAGES_MAX);
  const shortenedPreviousCount = allPreviousMessages.slice(-PREVIOUS_MESSAGES_MAX)
    .filter(message => message.text.length > PREVIOUS_MESSAGE_CHARS_MAX).length;
  const hasPreviousMessages = allPreviousMessages.length > 0;
  const hasAccountingDetails = Boolean(accountingDetails && Object.keys(accountingDetails).length);

  // A half-written report is a draft: leaving asks first, so the note and the ticked boxes are not lost.
  const dirty = !sent && (chosen !== rating || categories.length > 0 || note.trim().length > 0
    || share.questionAndAnswer || share.previousMessages || share.selectedAccountingDetails);
  const guardedClose = useGuardedClose(dirty, words('floFeedbackDialog.report'), onClose);
  const close = () => { if (!busy) guardedClose(); };
  // The shared dialog lifecycle (src/components/AGENTS.md): named title, initial focus, trapped Tab, the
  // top dialog's Escape and restored focus. Escape goes through `close`, so a half-written report is never
  // thrown away by a keystroke.
  const { dialogProps, titleId } = useDialog(close, true);

  /** Any change to the report invalidates a shown or in-flight preview, so a stale one can never return. */
  const changeReport = () => {
    previewRevision.current += 1;
    setPreview(null);
  };

  /** Switching the rating also drops what that rating hides, so nothing invisible is ever sent (FLO-Q P1). */
  const chooseRating = (value: 'up' | 'down') => {
    setChosen(value);
    changeReport();
    if (value === 'up') {
      setNote('');
      setCategories([]);
    }
  };

  const changeShare = (key: keyof typeof share, value: boolean) => {
    changeReport();
    setShare(previous => ({ ...previous, [key]: value }));
  };

  useEffect(() => {
    let alive = true;
    runCommand<OptionsResponse>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/flo/feedback/options` })
      .then(data => { if (alive) setOptions(data); })
      .catch(() => { /* the dialog still works with the rating alone */ });
    return () => { alive = false; };
  }, [workspaceId]);

  const allowed = options?.decision.allowed ?? false;
  const reason = options
    ? (options.explanation[language] ?? options.explanation.en)
    : '';

  const reportBody = () => {
    const sharedText: Record<string, unknown> = {};
    if (share.questionAndAnswer) sharedText.questionAndAnswer = { question: question ?? '', answer };
    if (share.previousMessages && boundedPreviousMessages.length) sharedText.previousMessages = boundedPreviousMessages;
    if (share.selectedAccountingDetails && accountingDetails && Object.keys(accountingDetails).length) {
      sharedText.selectedAccountingDetails = accountingDetails;
    }
    return {
      executionId, rating: chosen,
      // Only what the dialog is showing for this rating: a note or categories written under "Not helpful"
      // are never posted after switching to "Helpful" (they are hidden, so they are not sent).
      ...(chosen === 'down' && categories.length ? { categories } : {}),
      ...(chosen === 'down' && note.trim() ? { note: note.trim() } : {}),
      share,
      ...(Object.keys(sharedText).length ? { sharedText } : {}),
    };
  };

  const previewReport = async () => {
    if (previewBusy || busy) return;
    const revision = previewRevision.current;
    setPreviewBusy(true);
    setError('');
    try {
      const response = await runCommand<PreviewResponse>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/flo/feedback/preview`,
        method: 'POST',
        body: { ...reportBody(), language },
      });
      if (revision !== previewRevision.current) return;
      setPreview(response);
    } catch (err) {
      if (revision !== previewRevision.current) return;
      setPreview(null);
      setError(err instanceof Error ? err.message : t('The preview could not be prepared.'));
    } finally { setPreviewBusy(false); }
  };

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await runCommand<SubmitResponse>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/flo/feedback`,
        method: 'POST',
        body: reportBody(),
      });
      setSent(response);
      onSubmitted?.(chosen);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('The feedback could not be sent.'));
    } finally { setBusy(false); }
  };

  // The dialog role, the focus trap and Escape live on the overlay (the shape `ModalShell` uses), so the
  // backdrop is a plain layer rather than a second focusable "Close" in the tab order.
  return <div {...dialogProps} className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4">
    <div aria-hidden="true" onClick={close} className="absolute inset-0" />
    <div role="region" aria-label={t('How was this answer?')} tabIndex={0} className="relative max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-t-2xl bg-[var(--surface)] p-4 shadow-xl sm:rounded-xl sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <h2 id={titleId} className="text-lg font-semibold text-[var(--text)]">{sent ? t('Thank you') : t('How was this answer?')}</h2>
        <button type="button" onClick={close} disabled={busy} aria-busy={busy} aria-label={t('Close')} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--elevated)] disabled:opacity-50">
          <X aria-hidden="true" size={18} />
        {busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
      </div>

      {sent ? <div className="mt-3 space-y-3 text-sm">
        <p className="text-[var(--text)]">{sent.reference ? `${t('Your report was sent. Reference:')} ${sent.reference}` : t('Your rating was saved. Thank you.')}</p>
        {sent.reference && <p className="text-[var(--muted)]">{t('We may reply in the support case. Only what you ticked was sent.')}</p>}
        <button type="button" onClick={close} className="btn-tonal text-sm font-semibold text-[var(--text)]">{t('Done')}</button>
      </div> : <>
        <div className="mt-3 flex gap-2" role="group" aria-label={t('Rating')}>
          {(['up', 'down'] as const).map(value => <button key={value} type="button" aria-pressed={chosen === value} onClick={() => chooseRating(value)}
            className={`option-state inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 text-sm ${chosen === value ? 'border-[var(--brass)] bg-[var(--brass-soft)] text-[var(--brass-text)]' : 'border-[var(--line)] text-[var(--text)] hover:bg-[var(--elevated)]'}`}>
            {value === 'up' ? <ThumbsUp aria-hidden="true" size={16} /> : <ThumbsDown aria-hidden="true" size={16} />}
            {value === 'up' ? t('Helpful') : t('Not helpful')}
          </button>)}
        </div>

        {chosen === 'down' && <>
          <fieldset className="mt-4">
            <legend className="text-sm font-semibold text-[var(--text)]">{t('What went wrong?')}</legend>
            <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
              {(options?.categories ?? []).map(category => <label key={category.id} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-[var(--text)]">
                <TickBox checked={categories.includes(category.id)}
                  onChange={checked => { changeReport(); setCategories(previous => checked ? [...previous, category.id] : previous.filter(id => id !== category.id)); }} />
                <span>{localized({ en: category.label, he: category.he, es: category.es }, language)}</span>
              </label>)}
            </div>
          </fieldset>
          <label className="mt-4 block text-sm font-semibold text-[var(--text)]">{t('Anything else? (optional)')}
            <textarea value={note} onChange={event => { changeReport(); setNote(event.target.value.slice(0, 2000)); }} rows={3}
              className="input-field mt-1 w-full" />
          </label>
        </>}

        <fieldset className="mt-4">
          <legend className="text-sm font-semibold text-[var(--text)]">{t('What may support see?')}</legend>
          {!allowed && <p className="mt-1 text-xs text-[var(--warn)]">{t('This workspace does not allow sharing book content with support.')}</p>}
          {allowed && reason && <p className="mt-1 text-xs text-[var(--muted)]">{reason}</p>}
          <label className={`mt-1 flex min-h-11 cursor-pointer items-center gap-2 text-sm text-[var(--text)]`}>
            <TickBox checked={share.diagnostics}
              onChange={checked => changeShare('diagnostics', checked)} />
            <span>{t('Technical details (model, timings, checks — no book content)')}</span>
          </label>
          <label className={`mt-1 flex min-h-11 items-center gap-2 text-sm ${allowed ? 'cursor-pointer text-[var(--text)]' : 'text-[var(--muted)]'}`}>
            <TickBox checked={share.questionAndAnswer} disabled={!allowed}
              onChange={checked => changeShare('questionAndAnswer', checked)} />
            <span>{t('Your question and Flo’s answer (cleaned before it is sent)')}</span>
          </label>
          <label className={`mt-1 flex min-h-11 items-center gap-2 text-sm ${allowed && hasPreviousMessages ? 'cursor-pointer text-[var(--text)]' : 'text-[var(--muted)]'}`}>
            <TickBox checked={share.previousMessages} disabled={!allowed || !hasPreviousMessages}
              onChange={checked => changeShare('previousMessages', checked)} />
            <span>{t('Earlier messages (cleaned before it is sent)')}</span>
          </label>
          {omittedPreviousCount > 0 && <p className="text-xs text-[var(--muted)]">{t('Only the most recent {count} earlier messages can be shared.', { count: PREVIOUS_MESSAGES_MAX })}</p>}
          {shortenedPreviousCount > 0 && <p className="text-xs text-[var(--muted)]">{t('Messages longer than {count} characters are shortened before sharing.', { count: PREVIOUS_MESSAGE_CHARS_MAX })}</p>}
          <label className={`mt-1 flex min-h-11 items-center gap-2 text-sm ${allowed && hasAccountingDetails ? 'cursor-pointer text-[var(--text)]' : 'text-[var(--muted)]'}`}>
            <TickBox checked={share.selectedAccountingDetails} disabled={!allowed || !hasAccountingDetails}
              onChange={checked => changeShare('selectedAccountingDetails', checked)} />
            <span>{t('Selected accounting details (cleaned before it is sent)')}</span>
          </label>
        </fieldset>

        {options && <p className="mt-3 text-xs text-[var(--muted)]">{(options.retention[language] ?? options.retention.en).support}</p>}
        {options && <p className="mt-1 text-xs text-[var(--muted)]">{(options.retention[language] ?? options.retention.en).cleaned}</p>}
        {options && <p className="mt-1 text-xs text-[var(--muted)]">{(options.retention[language] ?? options.retention.en).training}</p>}

        {preview && <div data-testid="report-preview" className="mt-3 rounded-lg border border-[var(--line)] bg-[var(--elevated)] p-3 text-xs text-[var(--text)]">
          <p className="font-semibold">{t('Report preview')}</p>
          <p className="mt-1 text-[var(--muted)]">{t('This is what will be sent. Nothing has been sent yet.')}</p>
          <ul className="mt-2 space-y-1">
            {preview.preview.items.map(item => <li key={item.label}>
              <span className="font-semibold">{item.label}:</span>{' '}
              <span className={item.included ? '' : 'text-[var(--muted)]'}>{item.detail}</span>{' '}
              <span className="text-[var(--muted)]">{item.included ? t('Included') : t('Not sent')}</span>
            </li>)}
          </ul>
          {(preview.cleaned.previousMessages || preview.cleaned.selectedAccountingDetails) && <div className="mt-2 space-y-1 whitespace-pre-wrap break-words">
            {preview.cleaned.previousMessages && <p><span className="font-semibold">{t('Earlier messages (cleaned before it is sent)')}:</span> {preview.cleaned.previousMessages}</p>}
            {preview.cleaned.selectedAccountingDetails && <p><span className="font-semibold">{t('Selected accounting details (cleaned before it is sent)')}:</span> {preview.cleaned.selectedAccountingDetails}</p>}
          </div>}
        </div>}

        {error && <p role="alert" className="mt-3 text-sm text-[var(--neg)]">{error}</p>}
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <button type="button" onClick={close} disabled={busy} aria-busy={busy} className="min-h-11 rounded-lg px-3 text-sm text-[var(--muted)] hover:bg-[var(--elevated)] disabled:opacity-50">{t('Cancel')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
          <button type="button" onClick={() => void previewReport()} disabled={previewBusy || busy} aria-busy={previewBusy || busy} className="btn-tonal text-sm font-semibold text-[var(--text)] disabled:opacity-60">
            {previewBusy ? t('Preparing preview…') : t('Preview')}
          </button>
          <button type="button" onClick={() => void submit()} disabled={busy} aria-busy={busy} className="min-h-11 rounded-lg bg-[var(--brass)] px-4 text-sm font-semibold text-[var(--on-brass)] hover:bg-[var(--brass-hover)] disabled:opacity-60">
            {busy ? t('Sending…') : t('Send')}
          </button>
        </div>
      </>}
    </div>
  </div>;
}

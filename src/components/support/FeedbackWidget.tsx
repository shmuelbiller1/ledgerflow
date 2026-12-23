import { useEffect, useId, useRef, useState } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useDialog, useUnsavedChangesGuard } from '../../hooks/useDialog';
import { sendFeedback, FEEDBACK_APP_VERSION, FEEDBACK_KINDS, feedbackReference, feedbackScreenshotProblem, feedbackSubject, type FeedbackKind } from '../../lib/feedbackTicket';
import { attachFiles, readAsDataUrl } from '../../services/attachmentActions';
import { MAX_ATTACHMENT_BYTES, formatBytes } from '../../lib/attachments';
import { toast } from 'sonner';
import { pageLabel } from '../../config/pageLabels';
import { supportWords } from '../../locales/areas/support';
import { useArea } from '../../locales/useArea';

export default function FeedbackWidget() {
  const uid = useAuthStore(s => s.user?.uid);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  return <FeedbackForm key={`${workspaceId}:${uid}`} workspaceId={workspaceId} uid={uid} />;
}
function FeedbackForm({ workspaceId, uid }: { workspaceId: string | null; uid?: string }) {
  const t = useArea(supportWords);
  const screen = useUIStore(s => s.activeTab);
  const reportTab = useUIStore(s => s.activeReportTab);
  const settingsTab = useUIStore(s => s.activeSettingsTab);
  const [origin, setOrigin] = useState('');
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState('');
  const [kind, setKind] = useState<FeedbackKind>('problem');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [screenshot, setScreenshot] = useState<File | null>(null);
  const [preview, setPreview] = useState<{ file: File; url: string } | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [savedTicket, setSavedTicket] = useState<string | null>(null);
  const ticketRef = useRef<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!screenshot || feedbackScreenshotProblem(screenshot)) return;
    let cancelled = false;
    void readAsDataUrl(screenshot).then(url => { if (!cancelled) setPreview({ file: screenshot, url }); })
      .catch(() => { if (!cancelled) { setPreviewFailed(true); setError(supportWords.t('feedbackWidget.couldNotPreviewScreenshotChoose')); } });
    return () => { cancelled = true; };
  }, [screenshot]);
  const inputId = useId();
  const close = () => { if (!pending.current) setOpen(false); };
  useUnsavedChangesGuard(Boolean(body.trim() || screenshot));
  const { dialogProps, titleId } = useDialog(close, open);
  const sub = screen === 'reports' ? reportTab : screen === 'settings' ? settingsTab : undefined;
  const path = sub ? `${screen}/${sub}` : screen;
  const currentScreen = `${pageLabel({ tab: screen, sub })} (${path})`;
  useEffect(() => {
    function show() { if (!ticketRef.current && !body && !screenshot) setOrigin(currentScreen); setError(''); setOpen(true); }
    window.addEventListener('ledgerflow:feedback', show);
    return () => window.removeEventListener('ledgerflow:feedback', show);
  }, [currentScreen, body, screenshot]);
  const current = () => mounted.current && useAuthStore.getState().currentWorkspaceId === workspaceId && useAuthStore.getState().user?.uid === uid;
  const finish = (message: string) => {
    ticketRef.current = null; setSavedTicket(null); setBody(''); setKind('problem'); setScreenshot(null); setPreview(null); setOpen(false); toast.success(message);
  };
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!workspaceId || !uid || pending.current) return;
    if (screenshot) {
      const problem = feedbackScreenshotProblem(screenshot);
      if (problem) { setError(problem); return; }
    }
    pending.current = true; setBusy(true); setError('');
    try {
      const ticketId = ticketRef.current || await sendFeedback(workspaceId, uid, origin, body, kind);
      if (!current()) return;
      ticketRef.current = ticketId; setSavedTicket(ticketId);
      if (screenshot) {
        const result = await attachFiles(workspaceId, uid, { collection: 'supportTickets', id: ticketId, label: feedbackSubject(origin, kind) }, [screenshot]);
        if (!current()) return;
        if (result.saved.length !== 1 || result.refused.length) throw new Error(result.refused[0]?.reason || t('feedbackWidget.screenshotWasNotAttachedRetry'));
      }
      // G-06: a reference the tester can quote later (the ticket's short id)
      finish(`${screenshot ? 'Feedback saved with screenshot' : 'Feedback saved as a support ticket'}. Reference: ${feedbackReference(ticketId)}`);
    } catch (failure) { if (current()) setError(failure instanceof Error ? failure.message : t('feedbackWidget.couldNotSendFeedbackYour')); }
    finally { pending.current = false; if (current()) setBusy(false); }
  }
  return <>
    {open && <div {...dialogProps} className="fixed inset-0 z-[700] bg-black/60 flex items-center justify-center p-4">
      <form onSubmit={event => void submit(event)} className="bg-[var(--surface)] p-6 rounded-xl w-full max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto space-y-4">
        <h2 id={titleId} className="text-xl font-bold">{t('feedbackWidget.sendFeedback')}</h2>
        <p className="text-sm">{t('feedbackWidget.screenAppVersion', { origin, feedbackAppVersion: FEEDBACK_APP_VERSION })}</p>
        <label htmlFor={inputId} className="block">{kind === 'missing' ? t('feedbackWidget.whatToolFeatureDoYou') : kind === 'question' ? t('feedbackWidget.yourQuestion') : t('feedbackWidget.whatHappened')}</label>
        <textarea id={inputId} required maxLength={5000} rows={6} className="input-field w-full border rounded p-3" value={body} onChange={event => setBody(event.target.value)} readOnly={busy || Boolean(savedTicket)} />
        <fieldset className="space-y-1" disabled={busy || Boolean(savedTicket)}>
          <legend>{t('feedbackWidget.whatAbout')}</legend>
          {FEEDBACK_KINDS.map(k => <label key={k.value} className="flex items-center gap-2 min-h-11"><input type="radio" name={`${inputId}-kind`} value={k.value} checked={kind === k.value} onChange={() => setKind(k.value)} />{k.label}</label>)}
        </fieldset>
        <div className="space-y-2">
          <label htmlFor={`${inputId}-screenshot`} className="block">{t('feedbackWidget.addScreenshotOptional')}</label>
          <input ref={fileInput} id={`${inputId}-screenshot`} type="file" accept="image/png,image/jpeg,image/webp" aria-describedby={`${inputId}-file-help`}
            className="w-full min-h-11 file:min-h-11 max-w-full" disabled={busy || !uid || !workspaceId}
            onChange={event => { setScreenshot(event.target.files?.[0] || null); setPreview(null); setPreviewFailed(false); setError(''); }} />
          <p id={`${inputId}-file-help`} className="text-sm">{t('feedbackWidget.pngJpegWebpUpAttached', { bytes: formatBytes(MAX_ATTACHMENT_BYTES) })}</p>
          {screenshot && <>
            <p className="break-all text-sm"><bdi dir="auto">{screenshot.name}</bdi> <span className="text-[var(--muted)]">{t('feedbackWidget.attachedWhenYouSend', { bytes: formatBytes(screenshot.size) })}</span></p>
            {/* #1333 P0.7: choose, see, replace and remove without guessing which control does what;
                the native input (and its themed ::file-selector-button above) stays the real picker. */}
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-tonal min-h-11" disabled={busy || !uid || !workspaceId} onClick={() => fileInput.current?.click()}>{t('feedbackWidget.replaceScreenshot')}</button>
              <button type="button" className="btn-tonal min-h-11" disabled={busy} onClick={() => { setScreenshot(null); setPreview(null); setError(''); if (fileInput.current) fileInput.current.value = ''; }}>{t('feedbackWidget.removeScreenshot')}</button>
            </div>
            {feedbackScreenshotProblem(screenshot) ? <p role="alert">{feedbackScreenshotProblem(screenshot)}</p> : preview?.file === screenshot ? <img src={preview.url} alt={t('feedbackWidget.selectedScreenshotPreview')} className="max-h-32 max-w-full object-contain" /> : previewFailed ? null : <p role="status" className="text-sm">{t('feedbackWidget.preparingPreview')}</p>}
          </>}
        </div>
        {/* #1333 P0.7: one region that stays in place, so a screen reader hears each step as its text changes */}
        <p role="status">{busy ? savedTicket ? t('feedbackWidget.feedbackSavedAttachingScreenshot') : t('feedbackWidget.savingYourFeedback') : savedTicket ? t('feedbackWidget.feedbackSavedScreenshotNotAttached') : uid ? '' : t('feedbackWidget.signWorkspaceSendFeedbackGuest')}</p>
        {error && <p role="alert">{error}</p>}
        <div className="flex flex-wrap gap-3"><button type="button" className="btn-tonal min-h-11" onClick={close} disabled={busy}>{savedTicket ? t('feedbackWidget.close') : t('feedbackWidget.cancel')}</button>
          {savedTicket && <button type="button" className="btn-tonal min-h-11" disabled={busy} onClick={() => finish(t('feedbackWidget.feedbackSavedWithoutScreenshotReference', { feedbackReference: feedbackReference(savedTicket) }))}>{t('feedbackWidget.finishWithoutScreenshot')}</button>}
          <button type="submit" className="btn-primary min-h-11" disabled={busy || !uid || !workspaceId || !body.trim() || Boolean(screenshot && feedbackScreenshotProblem(screenshot)) || Boolean(savedTicket && !screenshot)}>{busy ? savedTicket ? t('feedbackWidget.attaching') : t('feedbackWidget.sending') : savedTicket ? t('feedbackWidget.retryScreenshot') : t('feedbackWidget.send')}</button></div>
      </form>
    </div>}
  </>;
}

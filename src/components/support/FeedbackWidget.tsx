import { useEffect, useId, useRef, useState } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useDialog, useUnsavedChangesGuard } from '../../hooks/useDialog';
import { keepFoundFeature, sendFeedback, FEEDBACK_APP_VERSION, FEEDBACK_KINDS, feedbackReference, feedbackScreenshotProblem, feedbackSubject, type FeedbackKind } from '../../lib/feedbackTicket';
import { attachFiles, readAsDataUrl } from '../../services/attachmentActions';
import { MAX_ATTACHMENT_BYTES, formatBytes } from '../../lib/attachments';
import { toast } from 'sonner';
import { pageLabel } from '../../config/pageLabels';
import { shellWords } from '../../locales/areas/shell-words';
import { useArea } from '../../locales/useArea';
import { featureSearch } from '../../locales/areas/featureSearch';
import { featureCatalog, featureAreaLabel } from '../../lib/featureCatalog';
import { searchFeatures, confidentResults, contentTokens, type FeatureSearchResult, type FeatureEntry } from '../../lib/featureSearch';
import { canUseFeature, guidanceFor, runFeatureAction } from '../../lib/featureActions';
import { moduleOfTab, isModuleOn } from '../../lib/modules';
import { pageKey, currentPage } from '../../lib/pinnedPages';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { draftData, removeDraft, saveDraft } from '../../lib/unfinishedWork';

export default function FeedbackWidget() {
  const uid = useAuthStore(s => s.user?.uid);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  return <FeedbackForm key={`${workspaceId}:${uid}`} workspaceId={workspaceId} uid={uid} />;
}
function FeedbackForm({ workspaceId, uid }: { workspaceId: string | null; uid?: string }) {
  const t = useArea(shellWords);
  const screen = useUIStore(s => s.activeTab);
  const ft = useArea(featureSearch);
  const language = useUIStore(s => s.language);
  const developerMode = useUIStore(s => s.developerMode);
  const modules = useAuthStore(s => s.getCurrentWorkspace()?.modules);
  const isOwner = useAuthStore(s => s.isAdmin);
  const role = useCurrentRole();
  const pinned = useUIStore(s => s.pinnedPages);
  const togglePinnedPage = useUIStore(s => s.togglePinnedPage);
  const [suggestions, setSuggestions] = useState<FeatureSearchResult[]>([]);
  const reportTab = useUIStore(s => s.activeReportTab);
  const settingsTab = useUIStore(s => s.activeSettingsTab);
  const savedDraft = draftData<{ body?: string; kind?: FeedbackKind; origin?: string }>(uid || null, workspaceId, 'feedback');
  const [origin, setOrigin] = useState(savedDraft?.origin || '');
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState(savedDraft?.body || '');
  const [kind, setKind] = useState<FeedbackKind>(savedDraft?.kind || 'problem');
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
      .catch(() => { if (!cancelled) { setPreviewFailed(true); setError(shellWords.t('feedbackWidget.couldNotPreviewScreenshotChoose')); } });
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
  // P3.1/P3.5: local-only matching while typing; the draft never leaves the browser for this.
  useEffect(() => {
    const typed = body.trim();
    const needsHelp = kind === 'missing' || kind === 'question';
    const intentWords = `${ft('feedback.intentWords', undefined, 'en')},${ft('feedback.intentWords', undefined, 'he')},${ft('feedback.intentWords')}`.split(',').map(word => word.trim().toLowerCase()).filter(Boolean);
    const lower = typed.toLowerCase();
    const lookingFor = intentWords.some(word => word && lower.includes(word));
    const searchable = typed.length >= 3 && (needsHelp || lookingFor);
    const timer = window.setTimeout(() => {
      if (!mounted.current) return;
      if (!searchable) { setSuggestions([]); return; }
      const catalog = featureCatalog({ language, developerMode, modules, isOwner, role });
      // A whole sentence can contain a misspelled feature word and a common exact word ("send estimtes to a customer").
      // Keep the best match for each word, then fill with the confident matches for the whole sentence.
      const perWord = contentTokens(typed).slice(0, 4).flatMap(token => searchFeatures(token, catalog, { language, limit: 1 }));
      const whole = confidentResults(searchFeatures(typed, catalog, { language }));
      const seen = new Set<string>();
      setSuggestions([...perWord, ...whole].filter(result => {
        if (seen.has(result.entry.id)) return false;
        seen.add(result.entry.id);
        return true;
      }).slice(0, 4));
    }, searchable ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [body, kind, language, developerMode, modules, isOwner, role, ft]);
  // EASY-6: keep an unfinished feedback draft for this person and workspace only, on this device.
  useEffect(() => {
    if (!workspaceId || !uid) return;
    if (!body.trim()) { removeDraft(uid, workspaceId, 'feedback'); return; }
    const page = currentPage({ activeTab: screen, activeReportTab: reportTab, activeSettingsTab: settingsTab });
    saveDraft(uid, workspaceId, { id: 'feedback', kind: 'feedback', page, data: { body, kind, origin } });
  }, [body, kind, origin, screen, reportTab, settingsTab, uid, workspaceId]);
  const current = () => mounted.current && useAuthStore.getState().currentWorkspaceId === workspaceId && useAuthStore.getState().user?.uid === uid;
  const openSuggestion = (result: FeatureSearchResult) => {
    const entry = result.entry;
    if (!current()) return;
    if (!canUseFeature(entry, { modules, isOwner, developerMode, role }, moduleOfTab, isModuleOn)) {
      const guidance = guidanceFor(entry);
      if (guidance) useUIStore.getState().goToPage(guidance);
      setOpen(false);
      return;
    }
    if (entry.actionId && runFeatureAction(entry.actionId)) { setOpen(false); return; }
    if (entry.page) { useUIStore.getState().goToPage(entry.page); setOpen(false); }
  };
  const pinSuggestion = (entry: FeatureEntry) => {
    if (!entry.page || !current()) return;
    togglePinnedPage(entry.page);
    toast.success(ft('feedback.addedShortcut'));
  };
  /** The person says this one was the answer: nothing they typed is sent, and support has nothing to answer. */
  const foundIt = async (entry: FeatureEntry) => {
    if (!uid || !workspaceId || pending.current || !current()) return;
    pending.current = true; setBusy(true); setError('');
    try {
      const kept = await keepFoundFeature(workspaceId, origin, entry.labels.en || entry.id, entry.id);
      if (!current()) return;
      if (!kept) { setError(ft('feedback.couldNotNoteFeature')); return; }
      finish(ft('feedback.resolvedNote'));
    } finally { pending.current = false; if (current()) setBusy(false); }
  };
  const finish = (message: string) => {
    if (uid && workspaceId) removeDraft(uid, workspaceId, 'feedback');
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
      const ticketId = ticketRef.current || await sendFeedback(workspaceId, uid, origin, body, kind, suggestions.map(result => result.entry.labels.en || result.entry.id), suggestions.map(result => result.entry.id));
      if (!current()) return;
      ticketRef.current = ticketId; setSavedTicket(ticketId);
      if (screenshot) {
        const result = await attachFiles(workspaceId, uid, { collection: 'supportTickets', id: ticketId, label: feedbackSubject(origin, kind) }, [screenshot]);
        if (!current()) return;
        if (result.saved.length !== 1 || result.refused.length) throw new Error(result.refused[0]?.reason || t('feedbackWidget.screenshotWasNotAttachedRetry'));
      }
      // G-06: a reference the tester can quote later (the ticket's short id)
      finish(t(screenshot ? 'feedbackWidget.savedWithScreenshot' : 'feedbackWidget.savedAsTicket', { reference: feedbackReference(ticketId) }));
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
        {suggestions.length > 0 && !savedTicket && (
          <section aria-label={ft('feedback.suggestHeading')} className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-2">
            <h3 className="text-sm font-semibold text-[var(--text)]">{ft('feedback.suggestHeading')}</h3>
            <p className="text-xs text-[var(--muted)]">{ft('feedback.localOnly')}</p>
            <ul className="space-y-2">
              {suggestions.map(result => {
                const entry = result.entry;
                const name = entry.labels[language] || entry.labels.en || entry.id;
                const description = entry.descriptions[language] || entry.descriptions.en || '';
                const available = entry.availability === 'available' && canUseFeature(entry, { modules, isOwner, developerMode, role }, moduleOfTab, isModuleOn);
                const pinnedHere = Boolean(entry.page && pinned.some(page => pageKey(page) === pageKey(entry.page!)));
                return (
                  <li key={entry.id} className="rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 space-y-1">
                    <p className="text-sm font-medium text-[var(--text)]">{name}</p>
                    <p className="text-xs text-[var(--muted)]">{featureAreaLabel(entry.area, language)}{description ? ` · ${description}` : ''}</p>
                    {!available && <p className="text-xs text-[var(--warn)]">{entry.availability === 'module-off' ? ft('guidance.moduleOff') : entry.availability === 'permission-limited' ? ft('guidance.permission') : ft('guidance.developer')}</p>}
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className="btn-tonal min-h-11" onClick={() => openSuggestion(result)}>{ft('feedback.openFeature')}</button>
                      {uid && workspaceId && <button type="button" className="btn-quiet min-h-11" disabled={busy} onClick={() => void foundIt(entry)}>{ft('feedback.thatWasIt')}</button>}
                      {entry.page && available && (
                        <button type="button" className="btn-tonal min-h-11 option-state" aria-pressed={pinnedHere} onClick={() => pinSuggestion(entry)}>
                          {pinnedHere ? ft('search.pinned') : ft('feedback.addShortcut')}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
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

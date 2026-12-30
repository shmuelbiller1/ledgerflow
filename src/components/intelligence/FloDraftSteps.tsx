import PostingPreviewPanel from '../../areas/accounting/ui/PostingPreviewPanel';
import type { PreviewOutcome, PreviewPosting } from '../../areas/accounting/domain/postingPreview';
import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import { numberedLines } from '../../areas/platform/domain/numberedLines';
import { runCommand, ServerCommandError, commandErrorMessage } from '../../lib/runCommand';
import { failed, ok, type ActionResult } from '../../lib/serverAction';
import { useDialog } from '../../hooks/useDialog';
import { formatCurrency } from '../../lib/moneyFormat';
import { assistantDate, assistantErrorText, assistantTextIn, useAssistantText } from './assistantText';
import { useUiLanguage } from '../../lib/i18n/useUiLanguage';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { intelligenceWords } from '../../locales/areas/intelligence';
import { useArea } from '../../locales/useArea';
import type { FloRecordingReport } from '../../lib/floRecording';
import FloWaitReason from './FloWaitReason';
import RuleOffers from './RuleOffers';
import type { RuleOffer } from '../../lib/sandboxReviewContract';
import { serverAnswer } from '../../locales/serverAnswer';

/**
 * Flo agent-first (#1067): the steps Flo drafted, accepted or removed right in the chat, so a person can work
 * through the day without leaving the conversation. Same server review as the Assistant drafts screen: each
 * acceptance is the server's own replay, and a high-risk step is applied alone and asked about twice.
 */
type StepState = 'pending' | 'accepted' | 'rejected' | 'needs-recheck' | 'failed' | 'undone';
type StepCategory = 'ready' | 'needsInput' | 'duplicates' | 'separateConfirmation' | 'completed' | 'needsRecheck' | 'failed';
interface StepPreview { closedMonth?: true; submittedApp?: string; submittedDraft?: string; title: string; lines: string[]; accounts?: Array<{ accountId: string; accountName?: string; amountCents: number; description?: string }>; posting?: PreviewPosting; outcomes?: PreviewOutcome[]; effectiveDate?: string }
interface Step { id: string; command: string; preview: StepPreview; state: StepState; failureReason: string | null }
interface ReviewPlan { categories: Record<StepCategory, string[]>; skipped?: Array<{ stepId: string; reason: string; message: string }> }
interface Review { id: string; revision: string; steps: Step[]; plan?: ReviewPlan; ruleOffers?: RuleOffer[] }

function parseReview(raw: unknown): Review {
  const body = raw as Review;
  if (!body || !Array.isArray(body.steps) || typeof body.revision !== 'string') throw new Error(assistantTextIn(uiLanguageNow())('The draft could not be read'));
  return body;
}

// a step the server could not rebuild stays listed with its reason, so an accept never makes it vanish (Codex #1075)
/** No draft yet (404) is an empty list, not a failed load. */
const isMissing = (err: unknown) => err instanceof ServerCommandError && err.status === 404;

const OPEN: ReadonlySet<StepState> = new Set(['pending', 'needs-recheck', 'failed']);

export function FloDraftSteps({ base, sandboxId, tick, onChanged, currency, locked = false, onBeforeChange, onAfterChange, draftId, waiting, onOpenRecording }: { /** why Flo did not record these by itself (#1470 E19) */ waiting?: FloRecordingReport['waiting']; onOpenRecording?: () => void; /** only the work a connected app sent together (#1470 E15) */ draftId?: string; base: string; sandboxId: string; tick: number; onChanged?: () => void; currency?: string; locked?: boolean; onBeforeChange?: () => boolean; onAfterChange?: () => void }) {
  const words = useArea(intelligenceWords);
  const [review, setReview] = useState<Review | null>(null);
  // kept apart: the list is read again right after an accept, and that answer carries no offer
  const [offers, setOffers] = useState<RuleOffer[]>([]);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [missing, setMissing] = useState(false);
  const [confirming, setConfirming] = useState<{ stepId: string; preview: StepPreview } | null>(null);
  const path = `${base}/${encodeURIComponent(sandboxId)}`;
  const t = useAssistantText();
  const language = useUiLanguage();

  // a late answer for a draft that is no longer selected is dropped (Codex #1075)
  const load = useCallback(async (isCurrent: () => boolean = () => true) => {
    try {
      const next = await runCommand({ path, parse: parseReview });
      if (isCurrent()) setReview(next);
    } catch (err) {
      // the draft on the server is not lost: keep what is shown and offer to try again (review of #1075)
      if (isCurrent()) { setLoadFailed(!isMissing(err)); setLoaded(true); }
      return;
    }
    if (isCurrent()) { setLoadFailed(false); setLoaded(true); }
  }, [path]);
  useEffect(() => {
    let current = true;
    runCommand({ path, parse: parseReview })
      .then(next => { if (current) { setReview(next); setLoadFailed(false); setLoaded(true); } })
      .catch(err => { if (current) { setLoadFailed(!isMissing(err)); setMissing(isMissing(err)); setLoaded(true); } });
    return () => { current = false; };
  }, [path, tick]);

  /** `stepIds` left out means every ready step the server lets through together; high-risk ones stay for their own confirmation (Codex #1075). */
  const act = async (kind: 'accept' | 'reject', stepIds?: string[], confirmHighRisk?: string): Promise<ActionResult> => {
    if (!review || review.id !== sandboxId) return failed(words('floDraftSteps.noDraftOpen'));
    if (busy || (onBeforeChange && !onBeforeChange())) return failed(words('floDraftSteps.anotherAssistantActionProgress'));
    setBusy(true); setError('');
    try {
      const rechecked = (stepIds ?? []).filter(id => review.steps.find(s => s.id === id)?.state === 'needs-recheck');
      const next = await runCommand({ path: `${path}/${kind}`, method: 'POST', parse: parseReview,
        body: { revision: review.revision, ...(stepIds ? { stepIds } : {}), ...(kind === 'accept' && rechecked.length ? { confirmRechecked: rechecked } : {}), ...(confirmHighRisk ? { confirmHighRisk } : {}) } });
      setReview(next); setConfirming(null); if (next.ruleOffers) setOffers(next.ruleOffers); onChanged?.();
      return ok(undefined);
    } catch (err) {
      const body = err instanceof ServerCommandError ? err.body as { code?: string; details?: { stepId?: string; preview?: StepPreview } } : undefined;
      if (body?.code === 'SANDBOX_HIGH_RISK_CONFIRM' && body.details?.stepId && body.details.preview) {
        setConfirming({ stepId: body.details.stepId, preview: body.details.preview });
      } else {
        setError(err instanceof ServerCommandError ? assistantErrorText(err, t, language, 'The assistant could not answer.') : commandErrorMessage(err));
        void load();
      }
      return failed(err);
    } finally { setBusy(false); onAfterChange?.(); }
  };

  const shown = review && review.id === sandboxId ? review : null;
  const plan = shown?.plan;
  const mine = shown?.steps.filter(s => !draftId || s.preview.submittedDraft === draftId) ?? [];
  const app = draftId ? mine[0]?.preview.submittedApp ?? '' : '';
  const open = mine.filter(s => OPEN.has(s.state));
  if (!loaded) return <p role="status" className="text-sm text-[var(--muted)]">{t('Loading…')}</p>;
  const categoryOf = (step: Step): StepCategory | null => {
    if (plan) {
      for (const key of Object.keys(plan.categories) as StepCategory[]) if (plan.categories[key].includes(step.id)) return key;
      return null;
    }
    return step.state === 'pending' ? 'ready' : step.state === 'needs-recheck' ? 'needsRecheck' : step.state === 'failed' ? 'failed' : null;
  };
  const acceptable = (step: Step) => {
    const category = categoryOf(step);
    return category ? (category === 'ready' || category === 'needsRecheck' || category === 'separateConfirmation') : step.state !== 'failed';
  };
  const reasonFor = (step: Step): string => {
    const category = categoryOf(step);
    if (category === 'needsRecheck' || category === 'failed') return '';
    const entry = plan?.skipped?.find(row => row.stepId === step.id);
    if (!entry) return '';
    switch (entry.reason) {
      case 'dimension-required': {
        const name = entry.message.replace(/^Choose\s+/i, '').trim();
        return name ? t('Choose {name}', { name }) : t('Choose project');
      }
      case 'duplicate': {
        const match = /step\s+(\S+)/.exec(entry.message)?.[1] ?? '';
        return entry.message.startsWith('Probable') ? t('Probable duplicate of step {step}', { step: match }) : t('Duplicate: same evidence as step {step}', { step: match });
      }
      case 'high-risk': return t('High-risk: confirm separately');
      case 'read-first': return t('An email: read it, then choose it to send it');
      case 'dependency': return t('Depends on an earlier step that is not ready');
      case 'needs-recheck': return t('Books changed: recheck');
      default: return serverAnswer(entry.message);
    }
  };
  const waitOf = (step: Step) => waiting?.find(row => row.stepId === step.id);
  /** the first change that waits for this reason carries the button, so it is not repeated down the list */
  const offeredOn = (step: Step) => {
    const wait = waitOf(step);
    return Boolean(wait) && open.find(other => { const row = waitOf(other); return row?.code === wait!.code && row.group === wait!.group; })?.id === step.id;
  };
  const ready = plan ? open.filter(s => categoryOf(s) === 'ready') : open.filter(s => s.state !== 'failed');
  // a failed reload only matters when there are changes on screen to keep
  // a failed load always shows, with Try again: the changes may still be saved even when none are on screen (Codex #1075)
  const reloadFailed = loadFailed;
  if (draftId && (missing || (shown && !mine.length))) return <p role="status" className="text-sm text-[var(--text)]">{t('The draft you asked for is closed or has expired.')}</p>;
  if (draftId && shown && !open.length) {
    const accepted = mine.filter(s => s.state === 'accepted').length;
    return <><p role="status" className="text-sm text-[var(--text)]">{t('Done: {accepted} recorded, {removed} not. You can close this page.', { accepted, removed: mine.length - accepted })}</p><RuleOffers offers={offers} /></>;
  }
  if (!open.length && !confirming && !error && !reloadFailed) return <RuleOffers offers={offers} />;
  const failedText = (step: Step): string => {
    const reason = step.failureReason;
    if (step.preview.closedMonth) return t('This month is closed, so nothing was recorded. Open the month and look here again, or change the date in Assistant drafts, or remove it.');
    if (draftId) return reason ? t('Nothing was applied: this change can no longer be made ({reason}). Remove it, or ask {name} to prepare it again.', { reason, name: app })
      : t('Nothing was applied: this change can no longer be made. Remove it, or ask {name} to prepare it again.', { name: app });
    return reason ? t('Nothing was applied: this change can no longer be made ({reason}). Remove it, or ask Flo to draft it again.', { reason })
      : t('Nothing was applied: this change can no longer be made. Remove it, or ask Flo to draft it again.');
  };
  const button = 'btn-tonal min-h-11 gap-1 px-3';
  return <section aria-label={draftId ? t('Work {name} prepared', { name: app }) : t('Changes Flo drafted')} className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-semibold text-[var(--text)]">{open.length === 1 ? t('Waiting for you: 1 change') : t('Waiting for you: {count} changes', { count: open.length })}</h2>
      {!draftId && ready.length > 1 && <button type="button" className={button} disabled={busy || locked} aria-busy={busy || locked} onClick={() => void act('accept')}>
        <Check aria-hidden="true" size={16} /> {busy || locked ? t('Saving…') : t('Accept all')}</button>}
      {draftId && ready.length > 0 && <button type="button" className="btn-primary" disabled={busy || locked} aria-busy={busy || locked} onClick={() => void act('accept', ready.map(s => s.id))}>
        <Check aria-hidden="true" size={16} /> {busy || locked ? t('Saving…') : ready.length > 1 ? t('Accept all {count}', { count: ready.length }) : t('Accept')}</button>}
    </div>
    {app && <p className="text-sm text-[var(--text)]">{t('Work {name} prepared', { name: app })}</p>}
    <p className="text-xs text-[var(--muted)]">{t('Nothing changes in your books until you accept.')}</p>
    {/* the same warning as the drafts screen: the server accepts what a step depends on with it (Codex #1075) */}
    {open.length > 1 && <p className="text-xs text-[var(--muted)]">{t('Accepting a change also accepts the earlier changes it depends on.')}</p>}
    {error && <p role="alert" className="text-sm text-[var(--neg)] dark:text-[var(--neg)]">{error}</p>}
    {reloadFailed && <p role="alert" className="text-sm text-[var(--neg)] dark:text-[var(--neg)]">{draftId ? t('Could not load this work. It is still saved.') : t("Could not load Flo's changes. Anything Flo drafted is still saved.")}
      <button type="button" className="btn-quiet ms-2 min-h-11 px-2" onClick={() => void load()}>{t('Try again')}</button></p>}
    <ul className="space-y-2">
      {open.map(step => <li key={step.id} className="rounded-lg border border-[var(--line)] p-2 text-sm">
        <p className="font-medium text-[var(--text)]">{step.preview.title}</p>
        {step.state === 'needs-recheck' && <p className="text-[var(--warn)] dark:text-[var(--warn)]">{draftId ? t('The books changed since {name} prepared this. Check it before accepting.', { name: app }) : t('The books changed since Flo drafted this. Check it before accepting.')}</p>}
        {categoryOf(step) !== 'needsRecheck' && categoryOf(step) !== 'failed' && reasonFor(step) && (
          <p className={categoryOf(step) === 'separateConfirmation' ? 'text-[var(--warn)] dark:text-[var(--warn)]' : 'text-[var(--muted)]'}>{reasonFor(step)}</p>
        )}
        {step.state === 'failed' && <p role="status" className={step.preview.closedMonth ? 'text-[var(--warn)]' : 'text-[var(--neg)] dark:text-[var(--neg)]'}>{failedText(step)}</p>}
        <ul className="list-disc ps-5 text-[var(--muted)]">{numberedLines(step.preview.lines).map(({ key, line }) => <li key={key}>{line}</li>)}</ul>
        {/* the posting itself, as the server will record it, so a person checks the real change, not Flo's words (Codex #1075) */}
        {step.preview.posting && <PostingPreviewPanel posting={step.preview.posting} outcomes={step.preview.outcomes} />}
        {step.preview.effectiveDate && <p className="text-xs text-[var(--muted)]">{t('Dated {day}', { day: assistantDate(step.preview.effectiveDate, language) })}</p>}
        {step.preview.accounts?.length ? <ul aria-label={t('Posting lines')} className="mt-1 space-y-0.5 text-xs">
          {step.preview.accounts.map(line => <li key={`${line.accountId}:${line.amountCents}:${line.description ?? ''}`} className="flex justify-between gap-2">
            <bdi>{line.accountName || line.accountId}</bdi><span className="tabular-nums">{currency ? formatCurrency(line.amountCents, currency) : words('floDraftSteps.currencyUnavailable')}</span></li>)}
        </ul> : null}
        {waitOf(step) && <FloWaitReason wait={waitOf(step)!} offer={offeredOn(step)} onOpenSettings={onOpenRecording} />}
        <div className="mt-2 flex flex-wrap gap-2">
          {acceptable(step) && !(draftId && ready.length === 1 && ready[0].id === step.id) && <button type="button" className={button} disabled={busy || locked} aria-busy={busy || locked} onClick={() => void act('accept', [step.id])}><Check aria-hidden="true" size={16} /> {busy || locked ? t('Saving…') : t('Accept')}</button>}
          <button type="button" className={button} disabled={busy || locked} aria-busy={busy || locked} onClick={() => void act('reject', [step.id])}><X aria-hidden="true" size={16} /> {busy || locked ? t('Saving…') : t('Remove')}</button>
        </div>
      </li>)}
    </ul>
    <RuleOffers offers={offers} />
    {confirming && <HighRiskConfirm preview={confirming.preview} busy={busy || locked} button={button}
      onApply={() => void act('accept', [confirming.stepId], confirming.stepId)} onClose={() => setConfirming(null)} />}
  </section>;
}

/** The second ask for a high-risk change, with the shared dialog behaviour: focus moves in, Tab stays, Escape closes (Codex #1075). */
function HighRiskConfirm({ preview, busy, button, onApply, onClose }: { preview: StepPreview; busy: boolean; button: string; onApply: () => void; onClose: () => void }) {
  const { dialogProps, titleId } = useDialog(() => { if (!busy) onClose(); });
  const t = useAssistantText();
  // drawn on the page itself, so a companion panel that hides while a modal is open cannot hide this one (Codex #1075)
  return createPortal(<div {...dialogProps} role="alertdialog" aria-labelledby={titleId} className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
    <div className="w-full max-w-md rounded-lg border border-[var(--warn-line)] bg-[var(--surface)] p-3 text-sm">
    <p id={titleId} className="font-semibold">{t('Confirm a high-risk change')}</p>
    <p className="font-medium">{preview.title}</p>
    <ul className="list-disc ps-5">{numberedLines(preview.lines).map(({ key, line }) => <li key={key}>{line}</li>)}</ul>
    <div className="mt-2 flex flex-wrap gap-2">
      <button type="button" className={button} disabled={busy} aria-busy={busy} onClick={onApply}>{busy ? t('Saving…') : t('Apply this change')}</button>
      <button type="button" className={button} disabled={busy} aria-busy={busy} onClick={onClose}>{busy ? t('Saving…') : t('Not now')}</button>
    </div>
    </div>
  </div>, document.body);
}

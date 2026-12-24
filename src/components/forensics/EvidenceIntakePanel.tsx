import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Clock, FileText, PauseCircle, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { percentWidthStyle } from '../../lib/percentBar';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import ExpandableSection from '../ui/ExpandableSection';
import { useAssistantText, type AssistantString } from '../intelligence/assistantText';
import ScheduledWorkSetting from '../platform/ScheduledWorkSetting';
import { formatDate } from '../../lib/utils';
import type { CloudDocument } from '../../types';
import {
  changeEvidenceIntakeRun,
  materializeStagedEvidenceRun,
  readEvidenceIntakeRun,
  readEvidenceIntakeRuns,
  startEvidenceIntakeRun,
  type PublicAgentRun,
} from '../../services/agentRuns';
import { forensicsWords } from '../../locales/areas/forensics';
import { useArea } from '../../locales/useArea';
import { stateWord } from '../../lib/stateWord';

const SHOWN = 10;
/** The last runs a person can look back at, so what a daily run did while they were away is not lost. */
const RUNS_SHOWN = 10;
const isActive = (run: PublicAgentRun) => ['queued', 'running', 'waiting_retry'].includes(run.status);

const wasScanned = (doc: CloudDocument) => typeof doc.metadata?.ocrText === 'string' && doc.metadata.ocrText.trim() !== '';
/** Such a file can still be picked: the record may be deleted by now, and the server checks. */
const isLinked = (doc: CloudDocument) => Boolean(doc.linkedTransactionId || (doc.linkedId && doc.linkedCollection));

function newRequestKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return `evidence:${crypto.randomUUID()}`;
  return `evidence:${Date.now()}`;
}

const STATUS_TEXT: Record<PublicAgentRun['status'], string> = {
  get queued() { return forensicsWords.t('evidenceIntakePanel.waitingStart'); }, get running() { return forensicsWords.t('evidenceIntakePanel.working'); }, get waiting_retry() { return forensicsWords.t('evidenceIntakePanel.tryingAgainSoon'); }, get succeeded() { return forensicsWords.t('evidenceIntakePanel.finished'); }, get failed() { return forensicsWords.t('evidenceIntakePanel.failed'); }, get cancelled() { return forensicsWords.t('evidenceIntakePanel.stopped'); },
};

const RECORD_STAGE_TEXT: Record<string, AssistantString> = {
  none: 'No bill', draft: 'Draft bill', posted: 'Posted bill', partly_paid: 'Partly paid bill',
  paid: 'Paid bill', void: 'Void bill', deleted: 'Bill deleted', unavailable: 'Bill unavailable', other: 'Bill recorded',
};
const PAYMENT_STAGE_TEXT: Record<string, AssistantString> = { none: 'No payment', unpaid: 'Unpaid', partly_paid: 'Partly paid', paid: 'Paid', unknown: 'Payment unknown' };
const DELIVERY_STAGE_TEXT: Record<string, AssistantString> = { none: 'Not delivered', pending: 'Delivery pending', failed: 'Delivery failed', delivered: 'Delivered' };
const EVIDENCE_STAGE_TEXT: Record<string, AssistantString> = { none: 'No evidence', proposed: 'Evidence proposed', linked: 'Evidence linked', needs_reading: 'Needs reading' };
const PROPOSAL_STAGE_TEXT: Record<string, AssistantString> = { none: 'No proposal', proposed: 'Draft proposal', draft_created: 'Proposal turned into a draft' };

type StageTexts = (key: AssistantString) => string;

function stageText(stages: NonNullable<NonNullable<PublicAgentRun['steps'][number]['stages']>>, t: StageTexts): string {
  const parts: string[] = [];
  const record = stages.record.state;
  if (record === 'none') {
    if (['proposed', 'linked', 'needs_reading'].includes(stages.evidence.state)) parts.push(t(EVIDENCE_STAGE_TEXT[stages.evidence.state]));
    if (stages.proposal.state === 'proposed') parts.push(t(PROPOSAL_STAGE_TEXT.proposed));
  } else {
    parts.push(t(RECORD_STAGE_TEXT[record]));
    const payment = stages.payment.state;
    if (payment === 'paid' || payment === 'partly_paid' || payment === 'unknown'
      || (payment === 'unpaid' && ['posted', 'partly_paid', 'other'].includes(record))) {
      parts.push(t(PAYMENT_STAGE_TEXT[payment]));
    }
  }
  if (stages.delivery.events > 0) parts.push(`${t(DELIVERY_STAGE_TEXT[stages.delivery.state])} (${stages.delivery.events})`);
  return parts.join(' · ');
}

/** One person-triggered action: prepare draft bills from selected Vault files and show run state. */
export default function EvidenceIntakePanel({ documents }: { documents: CloudDocument[] }) {
  const t = useArea(forensicsWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const say = useAssistantText();
  // a supplier's file is accepted or rejected in its own list
  const usable = useMemo(() => documents.filter(doc => doc.source !== 'vendor_portal' && !doc.deleteAfter), [documents]);
  const files = useMemo(() => usable.filter(wasScanned).sort((a, b) => Number(isLinked(a)) - Number(isLinked(b))), [usable]);
  const unread = usable.length - files.length;
  const [showAll, setShowAll] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const chosen = files.map(doc => doc.id).filter(id => selected.includes(id));
  const [run, setRun] = useState<PublicAgentRun | null>(null);
  const [past, setPast] = useState<PublicAgentRun[]>([]);
  const [starting, setStarting] = useState(false);
  const [changing, setChanging] = useState(false);
  const [holdForReview, setHoldForReview] = useState(false);
  const [materializing, setMaterializing] = useState(false);
  const requestKey = useRef('');

  useEffect(() => {
    if (!workspaceId) return;
    let cancelled = false;
    void readEvidenceIntakeRuns(workspaceId, RUNS_SHOWN).then(runs => {
      if (cancelled) return;
      setPast(runs);
      // a run the person started meanwhile stays on the screen
      setRun(current => current ?? runs.find(isActive) ?? runs[0] ?? null);
    }).catch(() => undefined);
    // another set of books never shows these
    return () => { cancelled = true; setRun(null); setPast([]); };
  }, [workspaceId]);

  useEffect(() => {
    if (!workspaceId || !run || run.pausedAt || !isActive(run)) return;
    const timer = window.setTimeout(() => {
      void readEvidenceIntakeRun(workspaceId, run.id).then(setRun)
        // one failed look must not end the watching
        .catch(() => setRun(current => current && { ...current }));
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [workspaceId, run]);

  if (!workspaceId || (usable.length === 0 && !run)) return null;

  const toggle = (id: string) => {
    requestKey.current = '';
    setSelected(prev => prev.includes(id) ? prev.filter(value => value !== id) : [...prev, id]);
  };

  const start = async () => {
    if (!workspaceId || chosen.length === 0 || starting) return;
    setStarting(true);
    try {
      requestKey.current = requestKey.current || newRequestKey();
      const started = await startEvidenceIntakeRun(workspaceId, chosen, requestKey.current, { staging: holdForReview });
      setRun(started);
      setPast(prev => [started, ...prev.filter(other => other.id !== started.id)]);
      requestKey.current = '';
      setSelected([]);
      toast.success(t('evidenceIntakePanel.preparingDraftBillsFromSelected'));
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('evidenceIntakePanel.billsCouldNotBePrepared'));
    } finally {
      setStarting(false);
    }
  };

  const change = async (action: 'cancel' | 'pause' | 'resume') => {
    if (!workspaceId || !run || changing) return;
    setChanging(true);
    try {
      setRun(await changeEvidenceIntakeRun(workspaceId, run.id, action));
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('evidenceIntakePanel.didNotWorkTryAgain'));
      // it may have finished meanwhile: show what it is now
      void readEvidenceIntakeRun(workspaceId, run.id).then(setRun).catch(() => undefined);
    } finally {
      setChanging(false);
    }
  };

  const materialize = async () => {
    if (!workspaceId || !run || materializing) return;
    const requestWorkspace = workspaceId;
    setMaterializing(true);
    try {
      const next = await materializeStagedEvidenceRun(requestWorkspace, run.id);
      if (useAuthStore.getState().currentWorkspaceId !== requestWorkspace) return;
      setRun(next);
    } catch (err) {
      if (useAuthStore.getState().currentWorkspaceId !== requestWorkspace) return;
      toast.error(err instanceof Error && err.message ? err.message : say('The staged bills could not be moved to review.'));
    } finally {
      if (useAuthStore.getState().currentWorkspaceId === requestWorkspace) setMaterializing(false);
    }
  };

  const active = run ? isActive(run) : false;
  const earlier = active ? [] : past.filter(other => other && other.id !== run?.id);

  return (
    <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3" aria-label={t('evidenceIntakePanel.prepareBillsFromFiles')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-black text-[var(--text)]">{t('evidenceIntakePanel.prepareBillsFromFiles')}</h2>
          <p className="text-xs text-[var(--muted)]">{t('evidenceIntakePanel.chooseScannedFilesFromVault')}</p>
        </div>
        {files.length > 0 && (
          <button type="button" onClick={() => void start()} disabled={starting || active || chosen.length === 0}
            className="h-10 px-4 rounded-lg bg-[var(--brass)] text-[var(--on-brass)] font-bold text-xs disabled:opacity-50">
            {starting ? t('evidenceIntakePanel.starting') : t('evidenceIntakePanel.prepareBills', { count: chosen.length })}
          </button>
        )}
      </div>

      {files.length > 0 && (
        <ul className="grid gap-2 sm:grid-cols-2">
          {(showAll ? files : files.slice(0, SHOWN)).map(doc => (
            <li key={doc.id} className="min-w-0">
              <label className="flex items-center gap-2 rounded-lg border border-[var(--line)] px-3 py-2 text-sm cursor-pointer">
                <input type="checkbox" checked={chosen.includes(doc.id)} onChange={() => toggle(doc.id)} disabled={active} />
                <FileText size={14} aria-hidden="true" className="shrink-0" />
                <span className="truncate">{doc.name || doc.id}</span>
                {isLinked(doc) && <span className="ms-auto shrink-0 text-xs text-[var(--muted)]">{t('evidenceIntakePanel.linkedAlready')}</span>}
              </label>
            </li>
          ))}
        </ul>
      )}
      {files.length > SHOWN && (
        <button type="button" onClick={() => setShowAll(value => !value)} aria-expanded={showAll} className="h-10 px-1 text-xs font-bold underline">
          {showAll ? t('evidenceIntakePanel.showFewerFiles') : t('evidenceIntakePanel.showAllFiles', { count: files.length })}
        </button>
      )}
      {files.length > 0 && (
        <label className="flex items-center gap-2 text-xs text-[var(--muted)] cursor-pointer">
          <input type="checkbox" checked={holdForReview} onChange={event => setHoldForReview(event.target.checked)} disabled={active} />
          {say('Hold prepared bills for review in a sandbox; no live draft bill is created until you accept')}
        </label>
      )}

      {unread > 0 && (
        <p className="text-xs text-[var(--muted)]">
          {unread === 1 ? t('evidenceIntakePanel.1FileHasNotBeen') : t('evidenceIntakePanel.filesHaveNotBeenScanned', { unread })}
        </p>
      )}

      <ScheduledWorkSetting works={['prepareBills']} />

      {run && (
        <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-2" aria-live="polite">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold">
              {run.status === 'succeeded' ? <CheckCircle2 size={16} aria-hidden="true" /> : run.status === 'failed' || run.status === 'cancelled' ? <XCircle size={16} aria-hidden="true" /> : run.pausedAt ? <PauseCircle size={16} aria-hidden="true" /> : <Clock size={16} aria-hidden="true" />}
              <span>{run.pausedAt ? t('evidenceIntakePanel.paused') : STATUS_TEXT[run.status]}</span>
              {run.completedAt && <span className="text-xs font-normal text-[var(--muted)]">{formatDate(run.completedAt)}</span>}
            </div>
            {active && (
              <div className="flex gap-1">
                <button type="button" disabled={changing} onClick={() => void change(run.pausedAt ? 'resume' : 'pause')}
                  className="h-10 px-3 rounded-lg text-xs font-bold underline disabled:opacity-50">{run.pausedAt ? t('evidenceIntakePanel.continue') : t('evidenceIntakePanel.pause')}</button>
                <button type="button" disabled={changing} onClick={() => void change('cancel')}
                  className="h-10 px-3 rounded-lg text-xs font-bold underline disabled:opacity-50">{t('evidenceIntakePanel.stop')}</button>
              </div>
            )}
          </div>
          <div className="h-2 rounded bg-[var(--ink)]/20 overflow-hidden">
            <div className="h-full bg-[var(--brass)] transition-all" style={percentWidthStyle(run.progress.percent)} />
          </div>
          <p className="text-xs text-[var(--muted)]">
            {t('evidenceIntakePanel.files', { phase: run.progress.phase, processed: run.progress.processed, total: run.progress.total })}{run.progress.prepared === 1 ? ` ${t('evidenceIntakePanel.1DraftBillPrepared')}` : ` ${t('evidenceIntakePanel.draftBillsPrepared', { prepared: run.progress.prepared })}`}{run.progress.skippedDuplicates > 0 ? ` ${t('evidenceIntakePanel.duplicateSkipped', { skippedDuplicates: run.progress.skippedDuplicates })}` : ''}{run.progress.failed > 0 ? ` ${t('evidenceIntakePanel.failed2', { failed: run.progress.failed })}` : ''}
          </p>
          {run.error && <p className="text-xs text-[var(--warn)]">{run.error}</p>}
          {run.steps.length > 0 && (
            <ul className="space-y-1 text-xs">
              {run.steps.map(step => (
                <li key={step.documentId} className="flex flex-wrap items-center justify-between gap-x-2">
                  <span className="truncate">{step.name}</span>
                  {step.billId
                    ? <button type="button" onClick={() => useUIStore.getState().openRecord({ type: 'bill', id: step.billId! })} aria-label={t('evidenceIntakePanel.openDraftBill', { name: step.name })} className="h-10 px-1 font-bold underline">{t('evidenceIntakePanel.openDraft')}</button>
                    : step.staged
                      ? step.sandboxUrl
                        ? <a href={step.sandboxUrl} className="h-10 px-1 font-bold underline">{say('Review draft')}</a>
                        : <button type="button" disabled={materializing} onClick={() => void materialize()} className="h-10 px-1 font-bold underline disabled:opacity-50">{say('Move to review')}</button>
                      : <span className="text-[var(--muted)]">{stateWord(step.status)}</span>}
                  {step.stages && <span className="w-full text-[var(--muted)]">{stageText(step.stages, say)}</span>}
                  {(step.error || step.note) && <span className={`w-full ${step.error ? 'text-[var(--warn)]' : 'text-[var(--muted)]'}`}>{step.error || step.note}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {earlier.length > 0 && (
        <ExpandableSection title={t('evidenceIntakePanel.earlierRuns', { count: earlier.length })} className="text-xs">
          <div className="flex flex-col items-start">
            {earlier.map(other => (
              <button key={other.id} type="button" onClick={() => setRun(other)} className="min-h-10 px-1 text-start underline">
                {t('evidenceIntakePanel.prepared', { date: formatDate(other.completedAt || other.createdAt), statusText: STATUS_TEXT[other.status], prepared: other.progress.prepared, total: other.progress.total })}
              </button>
            ))}
          </div>
        </ExpandableSection>
      )}
    </section>
  );
}

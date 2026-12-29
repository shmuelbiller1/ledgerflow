import React, { useEffect, useId, useRef, useState } from 'react';
import { commonWords } from '../../locales/areas/common';

import { toast } from 'sonner';
import { Sparkles, X } from 'lucide-react';
import { SETUP_AI_CREDITS } from '../../lib/aiCredits';
import { describeError } from '../../lib/errorRemedies';
import { guestSession } from '../../lib/db/guestDatabase';
import { setupText, setupTextWith } from '../../lib/i18n/setupTranslations';
import type { UiLanguage } from '../../lib/i18n/uiLanguage';
import { runCommand } from '../../lib/runCommand';
import type { SetupFile } from '../../lib/setupFiles';
import type { SetupPlan } from '../../lib/setupPlanApply';
import type { LabelRepairPreview } from '../../areas/setup/server/setupLabelRepairs';
import FileField from '../ui/FileField';
import SetupPlanView from './SetupPlanView';

const MAX_FILES = 6, MAX_FILE_CHARS = 120_000, MAX_STORY = 8_000;

type PendingReview = {
  id: string;
  plan: SetupPlan;
  revision?: string;
  connectedAi?: boolean;
  clientName?: string;
  grantId?: string;
  repairPreview?: LabelRepairPreview;
  preview?: { repairPreview?: LabelRepairPreview };
};

interface Props {
  workspaceId: string;
  currency: string;
  hasAccounts: boolean;
  language: UiLanguage;
  /** Saving began: the wizard stays open until it is finished. */
  onStarted: () => void;
  onSaved: () => Promise<void>;
}

/** AI-assisted setup: the person tells about the business, reviews Flo's plan, answers its questions and only then saves it. */
export default function SetupWithFlo({ workspaceId, currency, hasAccounts, language, onStarted, onSaved }: Props) {
  const t = (key: Parameters<typeof setupText>[0]) => setupText(key, language);
  const id = useId();
  const path = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/setup-plan`;
  const [credits, setCredits] = useState<number | null>(null);
  /** how long the server may work on one plan */
  const [seconds, setSeconds] = useState(60);
  const [story, setStory] = useState('');
  const [files, setFiles] = useState<SetupFile[]>([]);
  const [plan, setPlan] = useState<SetupPlan | null>(null);
  const [repairPreview, setRepairPreview] = useState<LabelRepairPreview | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  /** answers already sent, so a later plan does not forget them */
  const [answered, setAnswered] = useState<Array<{ ask: string; answer: string }>>([]);
  const [busy, setBusy] = useState<'plan' | 'save' | 'answers' | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [pendingRevision, setPendingRevision] = useState<string | null>(null);
  const [planNotice, setPlanNotice] = useState<string | null>(null);
  const [connectedAi, setConnectedAi] = useState(false);
  const [answersSent, setAnswersSent] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    if (guestSession()) return;
    let here = true;
    // A plan a connected AI prepared waits here for the owner's or accountant's yes; the same save runs after it.
    const waiting = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('setupReview') : null;
    if (waiting) {
      runCommand<{ pending: PendingReview }>({ path: `${path}/pending/${encodeURIComponent(waiting)}`, method: 'GET' })
        .then(r => { if (here && r?.pending) { setPendingId(r.pending.id); setPendingRevision(r.pending.revision ?? null); setPlan(r.pending.plan); setRepairPreview(r.pending.repairPreview ?? r.pending.preview?.repairPreview ?? null); setConnectedAi(Boolean(r.pending.connectedAi || r.pending.clientName || r.pending.grantId)); setCredits(0); } })
        .catch(error => {
          if (!here) return;
          const status = error && typeof error === 'object' && 'status' in error ? Number((error as { status?: unknown }).status) : 0;
          const body = error && typeof error === 'object' && 'body' in error ? (error as { body?: unknown }).body : undefined;
          const code = body && typeof body === 'object' && 'code' in body ? String((body as { code?: unknown }).code) : '';
          setReviewError(status === 403 || code === 'ROLE_REQUIRED' ? setupText('setup.review.noAccess', language)
            : status === 404 || code === 'NOT_FOUND' ? setupText('setup.review.notFound', language)
            : status === 409 || code === 'ALREADY_APPROVED' ? setupText('setup.review.alreadyApproved', language)
            : setupText('setup.review.loadFailed', language));
        });
      return () => { here = false; };
    }
    // not offered, or no answer: the wizard is complete without this part
    runCommand<{ offered: boolean; creditsLeft: number; seconds?: number }>({ path, method: 'GET' }).then(r => { if (here && r?.offered) { setCredits(r.creditsLeft); if (r.seconds) setSeconds(r.seconds); } }).catch(() => undefined);
    return () => { here = false; };
  }, [path, language]);

  if (reviewError) {
    return (
      <section data-testid="setup-with-flo" aria-labelledby={`${id}-heading`} className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4 space-y-4">
        <h2 id={`${id}-heading`} className="flex items-center gap-2 text-lg font-semibold"><Sparkles size={18} aria-hidden="true" /> {t('setup.ai.heading')}</h2>
        <p role="alert" className="text-sm">{reviewError}</p>
      </section>
    );
  }
  if (credits === null || (credits < 1 && !plan)) return null;

  const attempt = async (what: 'plan' | 'save' | 'answers', action: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(what);
    try { await action(); } catch (err) {
      const described = describeError(err, what === 'save' || what === 'answers' ? 'update' : 'load', language);
      toast.error(described.title, { description: described.remedy });
    } finally { busyRef.current = false; setBusy(null); }
  };

  const addFiles = async (picked: File[]) => {
    const { readSetupFile } = await import('../../lib/setupFileUpload');
    const read: SetupFile[] = [];
    for (const file of picked) {
      const got = await readSetupFile(file).catch(() => null);
      if (!got) toast.error(setupTextWith('setup.ai.fileUnreadable', language, { name: file.name }));
      else if (got.text.length > MAX_FILE_CHARS) toast.error(setupTextWith('setup.ai.fileTooLong', language, { name: file.name }));
      else read.push(got);
    }
    if (files.length + read.length > MAX_FILES) toast.error(t('setup.ai.tooManyFiles'));
    setFiles(all => [...all.filter(f => !read.some(r => r.name === f.name)), ...read].slice(0, MAX_FILES));
  };

  const ask = () => attempt('plan', async () => {
    const fresh = Object.entries(answers).flatMap(([question, answer]) => (answer.trim() ? [{ ask: question, answer: answer.trim() }] : []));
    const all = [...answered, ...fresh].slice(-12);
    const result = await runCommand<{ plan: SetupPlan; creditsLeft: number; repairPreview?: LabelRepairPreview; preview?: { repairPreview?: LabelRepairPreview } }>({ path, method: 'POST', timeoutMs: (seconds + 15) * 1000, body: { story: story.trim(), files, answers: all, ...(plan ? { previous: plan } : {}) } });
    setPlan(result.plan); setRepairPreview(result.repairPreview ?? result.preview?.repairPreview ?? null); setCredits(result.creditsLeft); setAnswered(all); setAnswers({});
  });

  const sendAnswers = () => attempt('answers', async () => {
    if (!pendingId || !plan) return;
    const list = plan.questions.flatMap(q => {
      const answer = (answers[q.ask] ?? '').trim();
      return answer ? [{ ask: q.ask, answer }] : [];
    });
    if (!list.length) return;
    await runCommand<{ id: string; answers: Array<{ ask: string; answer: string }>; pending: true }>({
      path: `${path}/pending/${encodeURIComponent(pendingId)}/answers`, method: 'POST', body: { answers: list, ...(pendingRevision ? { revision: pendingRevision } : {}) },
    });
    setAnswersSent(true);
  });

  const save = () => attempt('save', async () => {
    if (!plan) return;
    onStarted();
    // one server save, with one yes; the same function Flo and a connected AI's approved plan use
    try {
      const done = await runCommand<{ accounts: number; labels: number; values: number; rules: number; notSaved: number; repairsNotDone?: number }>({
        path: pendingId ? `${path}/pending/${encodeURIComponent(pendingId)}/approve` : `${path}/save`, method: 'POST',
        body: pendingId ? { revision: pendingRevision ?? '' } : { plan },
      });
      toast.success(setupTextWith('setup.ai.saved', language, { accounts: done.accounts, labels: done.labels, values: done.values, rules: done.rules }));
      if (done.repairsNotDone) toast.warning(t('setup.ai.repairsNotDone'));
      if (done.notSaved) toast.warning(setupTextWith('setup.ai.notSaved', language, { count: done.notSaved }));
      await onSaved();
    } catch (error) {
      if (!pendingId) throw error;
      const body = error && typeof error === 'object' && 'body' in error ? (error as { body?: unknown }).body : undefined;
      const record = body && typeof body === 'object' ? body as Record<string, unknown> : undefined;
      if (String(record?.code ?? '') !== 'PLAN_CHANGED') throw error;
      const message = typeof record?.message === 'string' && record.message.trim()
        ? record.message
        : 'The setup plan changed since you reviewed it. Review the new plan and try again.';
      setPlanNotice(message);
      const fresh = await runCommand<{ pending: PendingReview }>({ path: `${path}/pending/${encodeURIComponent(pendingId)}`, method: 'GET' });
      if (fresh?.pending) {
        setPendingId(fresh.pending.id);
        setPendingRevision(fresh.pending.revision ?? null);
        setPlan(fresh.pending.plan);
        setRepairPreview(fresh.pending.repairPreview ?? fresh.pending.preview?.repairPreview ?? null);
        setConnectedAi(Boolean(fresh.pending.connectedAi || fresh.pending.clientName || fresh.pending.grantId));
        setCredits(0);
        setAnswers({});
        setAnswered([]);
        setAnswersSent(false);
      }
    }
  });

  const startOver = () => { setPlan(null); setRepairPreview(null); setPendingId(null); setPendingRevision(null); setPlanNotice(null); setConnectedAi(false); setAnswersSent(false); setAnswers({}); setAnswered([]); };
  const creditLine = <p className="text-xs text-[var(--muted)]">{setupTextWith('setup.ai.credit', language, { left: credits, total: SETUP_AI_CREDITS })}</p>;

  return (
    <section data-testid="setup-with-flo" aria-labelledby={`${id}-heading`} className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4 space-y-4">
      <h2 id={`${id}-heading`} className="flex items-center gap-2 text-lg font-semibold"><Sparkles size={18} aria-hidden="true" /> {t('setup.ai.heading')}</h2>
      {planNotice && <p role="alert" className="text-sm">{planNotice}</p>}
      <div className="space-y-4" aria-busy={busy !== null}>
        {!plan ? (
          <>
            <p className="text-sm text-[var(--muted)]">{t('setup.ai.intro')}</p>
            <div className="space-y-1">
              <label htmlFor={`${id}-story`} className="micro-label">{t('setup.ai.story')}</label>
              <textarea id={`${id}-story`} dir="auto" rows={6} maxLength={MAX_STORY} className="input-field w-full px-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-lg text-sm"
                placeholder={t('setup.ai.storyExample')} value={story} onChange={e => setStory(e.target.value)} />
            </div>
            <div className="space-y-1">
              <label htmlFor={`${id}-files`} className="micro-label">{t('setup.ai.files')}</label>
              <FileField id={`${id}-files`} multiple accept=".csv,.tsv,.txt,.xlsx" aria-describedby={`${id}-files-hint`}
                onChange={e => { const picked = [...(e.target.files ?? [])]; e.target.value = ''; void addFiles(picked); }} />
              <p id={`${id}-files-hint`} className="text-xs text-[var(--muted)]">{t('setup.ai.filesHint')}</p>
              {files.length > 0 && (
                <ul className="flex flex-wrap gap-2">
                  {files.map(f => (
                    <li key={f.name} className="flex items-center gap-1 ps-3 rounded-lg border border-[var(--line)] text-sm">
                      <span dir="auto">{f.name}</span>
                      <button type="button" className="min-h-11 min-w-11 flex items-center justify-center" aria-label={setupTextWith('setup.ai.removeFile', language, { name: f.name })}
                        onClick={() => setFiles(all => all.filter(x => x !== f))}><X size={16} aria-hidden="true" /></button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {creditLine}
            <button type="button" className="btn-tonal min-h-11" onClick={ask} disabled={busy !== null || !story.trim()} aria-busy={busy !== null || undefined}>{busy === 'plan' ? setupTextWith('setup.ai.working', language, { count: Math.max(1, Math.round(seconds / 60)) }) : t('setup.ai.ask')}</button>
          </>
        ) : (
          <>
            <SetupPlanView plan={plan} language={language} currency={currency} repairPreview={repairPreview} answers={answers} onAnswer={(question, answer) => setAnswers(all => ({ ...all, [question]: answer }))} />
            {hasAccounts && <p className="text-sm">{t('setup.ai.replaces')}</p>}
            {creditLine}
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary min-h-11 bg-[var(--text)] text-[var(--surface)]" onClick={save} disabled={busy !== null} aria-busy={busy !== null || undefined}>{busy === 'save' ? t('setup.saving') : t('setup.ai.use')}</button>
              {(credits >= 1 || connectedAi) && plan.questions.length > 0 && <button type="button" className="btn-tonal min-h-11" onClick={connectedAi ? sendAnswers : ask} disabled={busy !== null || answersSent || !Object.values(answers).some(a => a.trim())} aria-busy={busy !== null || undefined}>{busy === 'plan' ? setupTextWith('setup.ai.working', language, { count: Math.max(1, Math.round(seconds / 60)) }) : busy === 'answers' ? t('setup.ai.sendingAnswers') : t('setup.ai.again')}</button>}
              <button type="button" className="btn-tonal min-h-11" onClick={startOver} disabled={busy !== null} aria-busy={busy !== null || undefined} title={busy !== null ? commonWords.t('loading') : undefined}>{t('setup.ai.startOver')}</button>
            </div>
          </>
        )}
        <p role="status" className="text-sm">{busy === 'plan' ? setupTextWith('setup.ai.working', language, { count: Math.max(1, Math.round(seconds / 60)) }) : busy === 'answers' ? t('setup.ai.sendingAnswers') : connectedAi && answersSent ? t('setup.ai.answersSent') : ''}</p>
      </div>
    </section>
  );
}

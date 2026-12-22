import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Clock, FileText, PauseCircle, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { percentWidthStyle } from '../../lib/percentBar';
import { useAuthStore } from '../../stores/useAuthStore';
import type { CloudDocument } from '../../types';
import {
  changeEvidenceIntakeRun,
  readEvidenceIntakeRun,
  readEvidenceIntakeRuns,
  startEvidenceIntakeRun,
  type PublicAgentRun,
} from '../../services/agentRuns';

function isGmailVaultFile(doc: CloudDocument): boolean {
  return (doc as CloudDocument & { source?: string }).source === 'gmail' || Boolean(doc.tags?.some(tag => String(tag).toLowerCase() === 'gmail'));
}

function newRequestKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return `evidence:${crypto.randomUUID()}`;
  return `evidence:${Date.now()}`;
}

const STATUS_TEXT: Record<PublicAgentRun['status'], string> = {
  queued: 'Waiting to start', running: 'Working', waiting_retry: 'Trying again soon', succeeded: 'Finished', failed: 'Failed', cancelled: 'Stopped',
};

/** One person-triggered action: prepare draft bills from selected Gmail Vault files and show run state. */
export default function EvidenceIntakePanel({ documents }: { documents: CloudDocument[] }) {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const gmailFiles = useMemo(() => documents.filter(isGmailVaultFile), [documents]);
  const [selected, setSelected] = useState<string[]>([]);
  const [run, setRun] = useState<PublicAgentRun | null>(null);
  const [starting, setStarting] = useState(false);
  const [changing, setChanging] = useState(false);
  const requestKey = useRef('');

  useEffect(() => {
    if (!workspaceId) return;
    let cancelled = false;
    void readEvidenceIntakeRuns(workspaceId, 1).then(runs => {
      if (!cancelled && runs[0] && ['queued', 'running', 'waiting_retry'].includes(runs[0].status)) setRun(runs[0]);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [workspaceId]);

  useEffect(() => {
    if (!workspaceId || !run || run.pausedAt || !['queued', 'running', 'waiting_retry'].includes(run.status)) return;
    const timer = window.setTimeout(() => {
      void readEvidenceIntakeRun(workspaceId, run.id).then(setRun)
        // one failed look must not end the watching
        .catch(() => setRun(current => current && { ...current }));
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [workspaceId, run]);

  if (gmailFiles.length === 0 && !run) return null;

  const toggle = (id: string) => {
    requestKey.current = '';
    setSelected(prev => prev.includes(id) ? prev.filter(value => value !== id) : [...prev, id]);
  };

  const start = async () => {
    if (!workspaceId || selected.length === 0 || starting) return;
    setStarting(true);
    try {
      requestKey.current = requestKey.current || newRequestKey();
      const started = await startEvidenceIntakeRun(workspaceId, selected, requestKey.current);
      setRun(started);
      requestKey.current = '';
      setSelected([]);
      toast.success('Preparing draft bills from the selected files.');
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : 'The bills could not be prepared.');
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
      toast.error(err instanceof Error && err.message ? err.message : 'That did not work. Try again.');
      // it may have finished meanwhile: show what it is now
      void readEvidenceIntakeRun(workspaceId, run.id).then(setRun).catch(() => undefined);
    } finally {
      setChanging(false);
    }
  };

  const active = run ? ['queued', 'running', 'waiting_retry'].includes(run.status) : false;

  return (
    <section className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3" aria-label="Prepare bills from Gmail files">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-black text-[var(--text)]">Prepare bills from Gmail files</h2>
          <p className="text-xs text-[var(--muted)]">Select files already in the Vault. This makes draft bills and links the existing files; it does not post to the ledger.</p>
        </div>
        {gmailFiles.length > 0 && (
          <button type="button" onClick={() => void start()} disabled={starting || selected.length === 0}
            className="h-10 px-4 rounded-lg bg-[var(--brass)] text-[var(--on-brass)] font-bold text-xs disabled:opacity-50">
            {starting ? 'Starting…' : `Prepare bills (${selected.length})`}
          </button>
        )}
      </div>

      {gmailFiles.length > 0 && (
        <ul className="grid gap-2 sm:grid-cols-2">
          {gmailFiles.map(doc => (
            <li key={doc.id}>
              <label className="flex items-center gap-2 rounded-lg border border-[var(--line)] px-3 py-2 text-sm cursor-pointer">
                <input type="checkbox" checked={selected.includes(doc.id)} onChange={() => toggle(doc.id)} disabled={active} />
                <FileText size={14} aria-hidden="true" />
                <span className="truncate">{doc.name || doc.id}</span>
              </label>
            </li>
          ))}
        </ul>
      )}

      {run && (
        <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-2" aria-live="polite">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold">
              {run.status === 'succeeded' ? <CheckCircle2 size={16} aria-hidden="true" /> : run.status === 'failed' || run.status === 'cancelled' ? <XCircle size={16} aria-hidden="true" /> : run.pausedAt ? <PauseCircle size={16} aria-hidden="true" /> : <Clock size={16} aria-hidden="true" />}
              <span>{run.pausedAt ? 'Paused' : STATUS_TEXT[run.status]}</span>
            </div>
            {active && (
              <div className="flex gap-1">
                <button type="button" disabled={changing} onClick={() => void change(run.pausedAt ? 'resume' : 'pause')}
                  className="h-10 px-3 rounded-lg text-xs font-bold underline disabled:opacity-50">{run.pausedAt ? 'Continue' : 'Pause'}</button>
                <button type="button" disabled={changing} onClick={() => void change('cancel')}
                  className="h-10 px-3 rounded-lg text-xs font-bold underline disabled:opacity-50">Stop</button>
              </div>
            )}
          </div>
          <div className="h-2 rounded bg-[var(--ink)]/20 overflow-hidden">
            <div className="h-full bg-[var(--brass)] transition-all" style={percentWidthStyle(run.progress.percent)} />
          </div>
          <p className="text-xs text-[var(--muted)]">
            {run.progress.phase}: {run.progress.processed} of {run.progress.total} files · {run.progress.prepared} draft bill{run.progress.prepared === 1 ? '' : 's'} prepared
            {run.progress.skippedDuplicates > 0 ? ` · ${run.progress.skippedDuplicates} duplicate skipped` : ''}
            {run.progress.failed > 0 ? ` · ${run.progress.failed} failed` : ''}
          </p>
          {run.error && <p className="text-xs text-[var(--warn)]">{run.error}</p>}
          {run.steps.length > 0 && (
            <ul className="space-y-1 text-xs">
              {run.steps.map(step => (
                <li key={step.documentId} className="flex flex-wrap items-center justify-between gap-x-2">
                  <span className="truncate">{step.name}</span>
                  <span className="text-[var(--muted)]">{step.billId ? `Draft ${step.billId.slice(0, 14)}…` : step.status.replace('_', ' ')}</span>
                  {(step.error || step.note) && <span className={`w-full ${step.error ? 'text-[var(--warn)]' : 'text-[var(--muted)]'}`}>{step.error || step.note}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

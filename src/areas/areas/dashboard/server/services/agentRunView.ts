import { SecurityService } from '../../services/securityService';
import type { Firestore } from '../db/firestore';
import { openSandboxStepKeys } from '../db/pg/sandboxReviewStore';
import { buildRunStepStages, type AgentRunStepStages } from './agentRunStages';
import type {
  AgentRunPhase,
  AgentRunProgress,
  AgentRunRecord,
  PublicAgentRun,
} from './agentRuns';
import { ANY_EMAIL, replaceEmails } from '../../lib/replaceEmails';

/** Person-safe run progress and redaction helpers shared with the run service. */
export function progressOf(run: Pick<AgentRunRecord, 'documentIds' | 'steps'>, phase: AgentRunPhase): AgentRunProgress {
  const totalCount = run.documentIds.length;
  const prepared = run.steps.filter(step => step.status === 'prepared' || step.status === 'staged').length;
  const skippedDuplicates = run.steps.filter(step => step.status === 'skipped_duplicate').length;
  const failed = run.steps.filter(step => step.status === 'failed').length;
  const needsReading = run.steps.filter(step => step.status === 'needs_reading').length;
  const processedCount = prepared + skippedDuplicates + failed + needsReading;
  return {
    phase,
    total: totalCount,
    processed: processedCount,
    prepared,
    skippedDuplicates,
    failed,
    percent: totalCount === 0 ? 100 : Math.min(100, Math.round((processedCount / totalCount) * 100)),
  };
}

export function scrub(value: unknown, max = 300): string {
  const text = SecurityService.scrubPII(String(value ?? ''))
    .replace(/Bearer\s+\S+/gi, 'Bearer [masked]');
  return replaceEmails(text, ANY_EMAIL, () => '[email]').slice(0, max);
}

export function toPublicAgentRun(run: AgentRunRecord, linkableStepKeys: ReadonlySet<string>, stagesByDocument?: Record<string, AgentRunStepStages>): PublicAgentRun {
  return {
    id: run.id,
    status: run.status,
    phase: run.phase,
    progress: run.progress,
    steps: run.steps.map(step => ({
      documentId: step.documentId,
      canonicalDocumentId: step.canonicalDocumentId,
      name: step.name,
      status: step.status,
      sourceVersion: step.sourceVersion,
      ...(step.matchedBy ? { matchedBy: step.matchedBy } : {}),
      ...(step.proposal ? { proposal: step.proposal } : {}),
      ...(step.billId ? { billId: step.billId } : {}),
      ...(step.linked !== undefined ? { linked: step.linked } : {}),
      ...(step.staged ? { staged: true } : {}),
      ...(step.sandboxId ? { sandboxId: step.sandboxId } : {}),
      ...(step.sandboxStepId ? { sandboxStepId: step.sandboxStepId } : {}),
      ...(step.sandboxId && step.sandboxStepId && linkableStepKeys.has(`${step.sandboxId}\u001f${step.sandboxStepId}`)
        ? { sandboxUrl: `/?sandboxId=${encodeURIComponent(step.sandboxId)}&workspaceId=${encodeURIComponent(run.workspaceId)}#sandbox-review` } : {}),
      ...(step.note ? { note: step.note } : {}),
      ...(step.error ? { error: step.error } : {}),
      ...(stagesByDocument?.[step.documentId] ? { stages: stagesByDocument[step.documentId] } : {}),
    })),
    error: run.lastError ? scrub(run.lastError) : null,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    startedAt: run.startedAt ?? null,
    completedAt: run.completedAt ?? null,
    pausedAt: run.pausedAt ?? null,
  };
}

/** A run nobody is working on: its retry is due, or its worker stopped. Workers save a run far more often than this. */
const STALLED_AFTER_MS = 15_000;
export function isStalledRun(run: Pick<PublicAgentRun, 'status' | 'updatedAt'> & { pausedAt?: string | null }, now = Date.now()): boolean {
  return !run.pausedAt && !['succeeded', 'failed', 'cancelled'].includes(run.status) && now - Date.parse(run.updatedAt) > STALLED_AFTER_MS;
}

/** A run view that links a draft only while its step waits in the viewer's open sandbox. */
export async function publicAgentRunView(
  db: Firestore,
  run: AgentRunRecord,
  personId?: string,
  stagesByDocument?: Record<string, AgentRunStepStages>,
): Promise<PublicAgentRun> {
  const [linkableStepKeys, stages] = await Promise.all([
    personId ? openSandboxStepKeys(db.pool, run.workspaceId, personId) : Promise.resolve(new Set<string>()),
    stagesByDocument ? Promise.resolve(stagesByDocument) : buildRunStepStages(db, run),
  ]);
  return toPublicAgentRun(run, linkableStepKeys, stages);
}

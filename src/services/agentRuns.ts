import { runCommand } from '../lib/runCommand';

export type PublicAgentRunStatus = 'queued' | 'running' | 'waiting_retry' | 'succeeded' | 'failed' | 'cancelled';

export type EvidenceStageState = 'none' | 'proposed' | 'linked' | 'needs_reading';
export type ProposalStageState = 'none' | 'proposed' | 'draft_created';
export type RecordStageState = 'none' | 'draft' | 'posted' | 'partly_paid' | 'paid' | 'void' | 'deleted' | 'unavailable' | 'other';
export type PaymentStageState = 'none' | 'unpaid' | 'partly_paid' | 'paid' | 'unknown';
export type DeliveryStageState = 'none' | 'pending' | 'failed' | 'delivered';

export interface AgentRunStepStages {
  evidence: { state: EvidenceStageState; documentId: string; sourceVersion: string };
  proposal: { state: ProposalStageState };
  record: { state: RecordStageState; billId?: string; billNumber?: string };
  payment: { state: PaymentStageState; amountPaidCents: number; totalCents: number };
  delivery: { state: DeliveryStageState; events: number };
}

export interface PublicAgentRunStep {
  documentId: string;
  canonicalDocumentId: string;
  name: string;
  status: 'pending' | 'analyzed' | 'needs_reading' | 'prepared' | 'staged' | 'skipped_duplicate' | 'failed';
  sourceVersion: string;
  matchedBy?: string;
  proposal?: {
    vendorName: string;
    number: string;
    date: string;
    dueDate: string;
    amountCents: number;
    currency: string;
    confidence: number;
  };
  billId?: string;
  linked?: boolean;
  staged?: boolean;
  sandboxId?: string;
  sandboxStepId?: string;
  sandboxUrl?: string;
  note?: string;
  error?: string;
  stages?: AgentRunStepStages;
}

export interface PublicAgentRun {
  id: string;
  status: PublicAgentRunStatus;
  phase: string;
  progress: {
    phase: string;
    total: number;
    processed: number;
    prepared: number;
    skippedDuplicates: number;
    failed: number;
    percent: number;
  };
  steps: PublicAgentRunStep[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  pausedAt: string | null;
}

type RunResponse = { status: 'success'; run: PublicAgentRun; created?: boolean };

const base = (workspaceId: string) => `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/agent-runs`;

export async function startEvidenceIntakeRun(
  workspaceId: string, documentIds: string[], idempotencyKey: string, options: { staging?: boolean } = {},
): Promise<PublicAgentRun> {
  const body = await runCommand<RunResponse>({
    path: base(workspaceId),
    method: 'POST',
    body: { documentIds, idempotencyKey, ...(options.staging ? { staging: true } : {}) },
  });
  return body.run;
}

/** #1470 D12: retry materializing staged bills into the signed-in person's review sandbox. */
export async function materializeStagedEvidenceRun(workspaceId: string, runId: string): Promise<PublicAgentRun> {
  const body = await runCommand<RunResponse>({
    path: `${base(workspaceId)}/${encodeURIComponent(runId)}/materialize`,
    method: 'POST',
    body: {},
  });
  return body.run;
}

export async function readEvidenceIntakeRun(workspaceId: string, runId: string): Promise<PublicAgentRun> {
  const body = await runCommand<RunResponse>({
    path: `${base(workspaceId)}/${encodeURIComponent(runId)}`,
  });
  return body.run;
}

export async function readEvidenceIntakeRuns(workspaceId: string, limit = 5): Promise<PublicAgentRun[]> {
  const body = await runCommand<{ status: 'success'; runs: PublicAgentRun[] }>({
    path: `${base(workspaceId)}?limit=${limit}`,
  });
  // an answer without a list must not take the page down
  return Array.isArray(body.runs) ? body.runs : [];
}

/** Stop, pause or continue a run. What it already prepared stays. */
export async function changeEvidenceIntakeRun(workspaceId: string, runId: string, action: 'cancel' | 'pause' | 'resume'): Promise<PublicAgentRun> {
  const body = await runCommand<RunResponse>({
    path: `${base(workspaceId)}/${encodeURIComponent(runId)}/${action}`,
    method: 'POST',
  });
  return body.run;
}

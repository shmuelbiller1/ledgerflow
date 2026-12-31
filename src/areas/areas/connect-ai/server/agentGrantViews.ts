import {
  newOperationsFor, type PartnerGrantPublic,
} from '../../../lib/agentPartnerContract';
import type { AgentGrantRecord, AgentGrantUsage } from '../../../server/auth/agentGrant';
import { formatTzDate } from '../../../lib/calendarDate';

export const emptyUsage = (now: Date): AgentGrantUsage => ({ day: formatTzDate(now, 'UTC'), requests: 0, evidence: 0, proposals: 0 });

export function grantEffectiveStatus(grant: AgentGrantRecord, now = Date.now()): 'active' | 'revoked' | 'expired' {
  if (grant.revokedAt || grant.status === 'revoked') return 'revoked';
  if (grant.status === 'expired' || Date.parse(grant.expiresAt) <= now) return 'expired';
  return 'active';
}

export function publicGrantView(grant: AgentGrantRecord, now = Date.now()): PartnerGrantPublic {
  return {
    id: grant.id, clientId: grant.clientId, clientName: grant.clientName, clientVersion: grant.clientVersion,
    personId: grant.personId, workspaceId: grant.workspaceId, operations: grant.operations, ...(grant.work ? { work: grant.work } : {}), fields: grant.fields,
    newOperations: newOperationsFor(grant), addSafe: grant.addSafe === true,
    sources: grant.sources, purpose: grant.purpose, budget: grant.budget, status: grantEffectiveStatus(grant, now),
    policyVersion: grant.policyVersion, oauthFlow: grant.oauthFlow, expiresAt: grant.expiresAt,
    createdAt: grant.createdAt, updatedAt: grant.updatedAt, revokedAt: grant.revokedAt ?? null,
    lastAccessAt: grant.lastAccessAt ?? null, lastError: grant.lastError ?? null,
    usage: grant.usage ?? emptyUsage(new Date(now)), schedules: grant.schedules ?? [],
    recording: { recordAlone: grant.recordAlone ?? null, throughApp: grant.throughApp ?? null, ...(grant.recordingGroups ? { groups: grant.recordingGroups } : {}) },
    workRequests: (grant.workRequests ?? []).map(record => ({
      id: record.id, kind: record.kind, status: record.status, evidenceId: record.evidenceId,
      ...(record.proposalId ? { proposalId: record.proposalId } : {}), ...(record.sandboxId ? { sandboxId: record.sandboxId } : {}),
      ...(record.reviewUrl ? { reviewUrl: record.reviewUrl } : {}), ...(record.note ? { note: record.note } : {}),
      ...(record.scheduleId ? { scheduleId: record.scheduleId } : {}), createdAt: record.createdAt, updatedAt: record.updatedAt,
    })),
    runs: (grant.runs ?? []).map(({ run, title, state, steps, updatedAt }) => ({ run, title, state, done: steps.filter(step => step.done).length, steps: steps.length, updatedAt })),
    tokenVersion: grant.tokenVersion,
  };
}

const idPart = (value: string) => Buffer.from(value, 'utf8').toString('base64url');
export const agentClientIdFor = (workspaceId: string, clientId: string) =>
  `client_${idPart(`${workspaceId}\u001f${clientId}`)}`;

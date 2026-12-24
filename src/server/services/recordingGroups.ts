/**
 * #1470 E19 (docs/PLAN.md §21): the owner chooses with switches which kinds of work a connected app may
 * record alone. The chosen kinds are saved on the private grant row and read by `partnerRecordingGroups`
 * when a prepared step is checked. An unknown kind is refused; an empty list means nothing is allowed.
 */
import { z } from 'zod';
import type { Firestore } from '../db/firestore';
import {
  AGENT_GRANTS_COLLECTION, AgentGrantRefused, grantEffectiveStatus, publicGrantView, requireWorkspaceOwner,
  type AgentGrantRecord,
} from '../auth/agentGrant';
import { writeServerAuditLog } from './auditLogService';
import { DEFAULT_RECORDING_GROUPS, RECORDING_GROUPS, type RecordingGroup } from '../../lib/recordingRules';
import type { PartnerGrantPublic } from '../../lib/agentPartnerContract';

export const recordingGroupsSchema = z.object({
  groups: z.array(z.enum(RECORDING_GROUPS)).max(RECORDING_GROUPS.length),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.groups).size !== value.groups.length) ctx.addIssue({ code: 'custom', path: ['groups'], message: 'List each group once' });
});
export type RecordingGroupsInput = z.infer<typeof recordingGroupsSchema>;

export interface RecordingGroupsView {
  groups: RecordingGroup[];
  available: readonly RecordingGroup[];
  defaultGroups: readonly RecordingGroup[];
}

/** Read the kinds a connection may record; missing means the default everyday groups. */
export async function getRecordingGroups(db: Firestore, workspaceId: string, grantId: string): Promise<RecordingGroupsView> {
  const grant = (await db.collection(AGENT_GRANTS_COLLECTION).doc(grantId).get()).data() as AgentGrantRecord | undefined;
  if (!grant || grant.workspaceId !== workspaceId) throw new AgentGrantRefused('Connected app not found', 404, 'NOT_FOUND');
  return {
    groups: grant.recordingGroups !== undefined ? [...grant.recordingGroups] : [...DEFAULT_RECORDING_GROUPS],
    available: RECORDING_GROUPS,
    defaultGroups: DEFAULT_RECORDING_GROUPS,
  };
}

/** Owner saves the chosen kinds for one connection. An empty list is saved as nothing allowed. */
export async function setRecordingGroups(
  db: Firestore,
  workspaceId: string,
  grantId: string,
  actor: { uid: string; email?: string },
  groups: readonly RecordingGroup[],
  now = Date.now(),
): Promise<{ grant: PartnerGrantPublic; groups: RecordingGroup[] }> {
  await requireWorkspaceOwner(db, workspaceId, actor.uid);
  const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
  const at = new Date(now).toISOString();
  const ordered = RECORDING_GROUPS.filter(group => groups.includes(group));
  let saved: AgentGrantRecord | undefined;
  await db.runTransaction(async tx => {
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== workspaceId) throw new AgentGrantRefused('Connected app not found', 404, 'NOT_FOUND');
    if (grantEffectiveStatus(grant, now) === 'revoked') throw new AgentGrantRefused('This grant was revoked', 409, 'AGENT_GRANT_REVOKED');
    const nextGrant: AgentGrantRecord = { ...grant, recordingGroups: ordered, updatedAt: at };
    saved = nextGrant;
    tx.set(ref, nextGrant, { merge: false });
    await writeServerAuditLog({
      workspaceId, uid: actor.uid, ...(actor.email ? { email: actor.email } : {}),
      action: 'AGENT_RECORDING_GROUPS_CHANGED', entityType: 'agentGrant', entityId: grantId,
      details: {
        description: `Changed what "${grant.clientName}" may record alone`,
        groups: ordered, clientId: grant.clientId, clientName: grant.clientName,
      },
    }, { db, tx });
  });
  return { grant: publicGrantView(saved!, now), groups: ordered };
}

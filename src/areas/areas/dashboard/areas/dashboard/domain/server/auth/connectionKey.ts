/**
 * A connection key (owner, 25 Dec 2026): for an app that only has a box for a key or "bearer token" and cannot open our
 * sign-in page, such as Freebuff. It is a connected app like any other: one set of books, what the owner ticked, an end
 * date, daily limits, its line in the history, and Revoke in Settings, which stops it at the next request.
 *
 * What differs, because the key lies with another company and there is no sign-in behind it: it is shown once and only its
 * fingerprint is kept, it reads only unless more is ticked, and it can never be allowed to record by itself.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import type { Firestore } from '../db/firestore';
import { writeServerAuditLog } from '../services/auditLogService';
import { alertConnectionKeyCreated } from '../services/securityAlertService';
import { sendSecurityEmail } from '../../areas/platform/server/securityEmail';
import { assertWorkspaceActiveForCommand } from '../utils/commandExecutor';
import { agentDigest } from './agentSecrets';
import {
  AGENT_CLIENTS_COLLECTION, AGENT_GRANTS_COLLECTION, AgentGrantRefused, agentClientIdFor, emptyUsage, grantEffectiveStatus,
  partnerWorkSchema, publicGrantView, refuseWhileStopped, requireWorkspaceOwner, type AgentClientRecord, type AgentGrantRecord,
} from './agentGrant';
import { recordConnectAiEvent } from '../../areas/connect-ai/server/funnel';
import {
  PARTNER_DEFAULT_BUDGET, PARTNER_DEFAULT_FIELDS, PARTNER_DEFAULT_OPERATIONS, PARTNER_GRANT_DEFAULT_DAYS, PARTNER_GRANT_MAX_DAYS,
  PARTNER_OPERATION_NAMES, PARTNER_KEYS_PER_WORKSPACE, PARTNER_KEY_OPERATIONS, PARTNER_KEY_PREFIX, PARTNER_POLICY_VERSION, PARTNER_SOURCES_DEFAULT, PARTNER_WORK_KINDS,
  withNeededOperations, type PartnerGrantPublic, type PartnerOperation,
} from '../../lib/agentPartnerContract';

export const connectionKeyInput = z.object({
  name: z.string().trim().min(1).max(80),
  operations: z.array(z.enum(PARTNER_KEY_OPERATIONS as [PartnerOperation, ...PartnerOperation[]])).max(10).optional(),
  work: partnerWorkSchema.optional(),
  expiresInDays: z.number().int().min(1).max(PARTNER_GRANT_MAX_DAYS).optional(),
}).strict();
/** Sent to the consent address: a key instead of a one-time code. */
export const connectionKeyRequest = z.object({ connectionKey: connectionKeyInput }).strict();

/** Makes the key and its grant. `key` is in this answer only: nobody, we included, can read it again. */
export async function createConnectionKey(
  db: Firestore, workspaceId: string, actor: { uid: string; email?: string; aal?: unknown }, input: z.infer<typeof connectionKeyInput>, now = Date.now(),
): Promise<{ key: string; grant: PartnerGrantPublic }> {
  // as for an API key: none for books that are suspended, being deleted or moved
  const workspace = await requireWorkspaceOwner(db, workspaceId, actor.uid);
  assertWorkspaceActiveForCommand(workspace, 'apikey.provision');
  refuseWhileStopped(workspace);
  const at = new Date(now).toISOString();
  const grantId = `grant_${crypto.randomBytes(16).toString('base64url')}`;
  const clientId = `key-${crypto.randomBytes(12).toString('hex')}`;
  const key = `${PARTNER_KEY_PREFIX}${grantId}.${crypto.randomBytes(32).toString('base64url')}`;
  const operations = withNeededOperations(input.operations ?? PARTNER_DEFAULT_OPERATIONS);
  const grant: AgentGrantRecord = {
    id: grantId, workspaceId, clientId, clientName: input.name, personId: actor.uid, ...(actor.email ? { personEmail: actor.email } : {}), twoStep: actor.aal === 'aal2',
    operations, ...(input.work && operations.includes('drafts.prepare') ? { work: PARTNER_WORK_KINDS.filter(kind => input.work!.includes(kind)) } : {}),
    seenOperations: [...PARTNER_OPERATION_NAMES],
    fields: [...PARTNER_DEFAULT_FIELDS], sources: [...PARTNER_SOURCES_DEFAULT], purpose: 'Connection key', budget: { ...PARTNER_DEFAULT_BUDGET },
    status: 'active', policyVersion: PARTNER_POLICY_VERSION, oauthFlow: 'connection_key', keyHash: agentDigest(key),
    expiresAt: new Date(now + (input.expiresInDays ?? PARTNER_GRANT_DEFAULT_DAYS) * 86_400_000).toISOString(),
    createdAt: at, updatedAt: at, revokedAt: null, revokedBy: null, tokenVersion: 1,
    codeHash: null, codeChallenge: null, codeChallengeMethod: null, codeExpiresAt: null, codeUsedAt: null, refreshHash: null, refreshExpiresAt: null,
    openSandboxId: null, usage: emptyUsage(new Date(now)), lastAccessAt: null, lastError: null, schedules: [], workRequests: [], drafts: [], questions: [],
    createdAtBy: actor.uid,
  };
  const client: AgentClientRecord = {
    id: agentClientIdFor(workspaceId, clientId), workspaceId, clientId, name: input.name, grantId, status: 'active', createdBy: actor.uid, createdAt: at, updatedAt: at,
  };
  await db.runTransaction(async tx => {
    const live = (await tx.get(db.collection(AGENT_GRANTS_COLLECTION).where('workspaceId', '==', workspaceId))).docs
      .map(doc => doc.data() as AgentGrantRecord).filter(row => row.oauthFlow === 'connection_key' && grantEffectiveStatus(row, now) === 'active');
    if (live.length >= PARTNER_KEYS_PER_WORKSPACE) {
      throw new AgentGrantRefused('These books have too many keys. Revoke one you no longer use first.', 409, 'KEY_LIMIT', { limit: PARTNER_KEYS_PER_WORKSPACE });
    }
    tx.set(db.collection(AGENT_CLIENTS_COLLECTION).doc(client.id), client);
    tx.set(db.collection(AGENT_GRANTS_COLLECTION).doc(grantId), grant);
    await writeServerAuditLog({
      workspaceId, uid: actor.uid, ...(actor.email ? { email: actor.email } : {}),
      action: 'AGENT_KEY_CREATED', entityType: 'agentGrant', entityId: grantId,
      details: {
        description: `Made a connection key for "${input.name}"`, clientId, clientName: input.name, operations: grant.operations,
        ...(grant.work ? { work: grant.work } : {}), expiresAt: grant.expiresAt,
      },
    }, { db, tx });
  });
  // SEC-12: the owners are told that a key exists, never the key
  await alertConnectionKeyCreated(db, { workspaceId, email: actor.email, keyName: input.name, until: grant.expiresAt.slice(0, 10) });
  await sendSecurityEmail(db, {
    workspaceId, uid: actor.uid, email: actor.email, kind: 'newApp',
    values: { appName: input.name, time: `${at.slice(0, 16).replace('T', ' ')} UTC` },
  }).catch(() => undefined);
  await recordConnectAiEvent(db, workspaceId, actor.uid, 'finished');
  return { key, grant: publicGrantView(grant, now) };
}

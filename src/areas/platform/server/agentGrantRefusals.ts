/**
 * Section E (#1470): refusal logging for agent grants.
 *
 * Kept apart from `agentGrant.ts` so the grant lifecycle module stays under the 800-line limit.
 */
import type { Firestore } from '../../../server/db/firestore';
import { writeServerAuditLog } from '../../../server/services/auditLogService';
import { agentDigest as secretDigest, constantTimeEqualHex } from '../../../server/auth/agentSecrets';
import type { AgentGrantRecord } from '../../../server/auth/agentGrant';

export const AGENT_GRANTS_COLLECTION = 'agentGrants';

export async function recordAgentGrantError(db: Firestore, grantId: string, workspaceId: string, code: string, message: string, now = Date.now()): Promise<boolean> {
  try {
    const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
    const grant = (await ref.get()).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== workspaceId) return false;
    const at = new Date(now).toISOString();
    const shown = message.slice(0, 200);
    await ref.update({ lastError: { code, message: shown, at } });
    // Every refused call is kept in the owner's audit trail with the key's name and the time.
    await writeServerAuditLog({
      workspaceId, uid: grant.personId, ...(grant.personEmail ? { email: grant.personEmail } : {}),
      action: 'AGENT_REQUEST_REFUSED', entityType: 'agentGrant', entityId: grantId,
      details: {
        description: `Refused a request from "${grant.clientName}" (${grant.clientId}): ${code}`,
        clientId: grant.clientId, clientName: grant.clientName, keyName: grant.clientName, code, message: shown, at,
      },
      timestamp: at,
    }, { db });
    return true;
  } catch {
    // Error reporting must never hide the original refusal.
    return false;
  }
}

/** A revoked connection key keeps the same answer as an unknown one, but its exact former key is still logged for its owner. */
export async function recordRevokedConnectionKey(db: Firestore, key: string, now = Date.now()): Promise<void> {
  const [, grantId] = /^lfk_(grant_[A-Za-z0-9_-]{16,64})\.[A-Za-z0-9_-]{43}$/.exec(key) ?? [];
  if (!grantId) return;
  const grant = (await db.collection(AGENT_GRANTS_COLLECTION).doc(grantId).get()).data() as AgentGrantRecord | undefined;
  if (grant?.oauthFlow !== 'connection_key' || !grant.revokedKeyHash || !constantTimeEqualHex(secretDigest(key), grant.revokedKeyHash)) return;
  await recordAgentGrantError(db, grantId, grant.workspaceId, 'AGENT_TOKEN_INVALID', 'The agent grant token is invalid or has expired', now);
}

import crypto from 'node:crypto';
import type { Firestore } from '../../../server/db/firestore';

export type ConnectAiEventStage = 'seen' | 'started' | 'finished';

/**
 * Codes a person's id with the server's secret (HMAC-SHA256 with SYSTEM_SALT), as other server
 * keys are made. A row holds a coded person per stage: counts reach, start and finish without
 * any book data. Kept apart from `agentGrant.ts` so the grant lifecycle module stays under the
 * 800-line limit.
 */
export function codedPersonKey(uid: string): string {
  const secret = process.env.SYSTEM_SALT || process.env.SESSION_SECRET;
  if (!secret) throw new Error('SYSTEM_SALT is required to code connect AI counts');
  return crypto.createHmac('sha256', secret).update(uid).digest('hex');
}

export async function recordConnectAiEvent(db: Firestore, workspaceId: string, uid: string, stage: ConnectAiEventStage): Promise<boolean> {
  try {
    const personKey = codedPersonKey(uid);
    await db.collection('connectAiEvents').doc(`${stage}:${personKey}`).set({
      workspaceId, stage, personKey, at: new Date().toISOString(),
    }, { merge: true });
    return true;
  } catch {
    // Counting never blocks connecting or stopping an assistant.
    return false;
  }
}

import crypto from 'node:crypto';
import type { Firestore } from '../../../server/db/firestore';

export type ConnectAiEventStage = 'seen' | 'started' | 'finished';

/**
 * One anonymous row per person and stage: counts reach, start and finish without any book data.
 * Kept apart from `agentGrant.ts` so the grant lifecycle module stays under the 800-line limit.
 */
export async function recordConnectAiEvent(db: Firestore, workspaceId: string, uid: string, stage: ConnectAiEventStage): Promise<boolean> {
  try {
    const personKey = crypto.createHash('sha256').update(uid).digest('hex');
    await db.collection('connectAiEvents').doc(`${stage}:${personKey}`).set({
      workspaceId, stage, personKey, at: new Date().toISOString(),
    }, { merge: true });
    return true;
  } catch {
    // Counting never blocks connecting or stopping an assistant.
    return false;
  }
}

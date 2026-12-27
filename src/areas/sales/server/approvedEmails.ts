/** Emails a person approved that did not go out, or of which nobody knows: the owner hears of each one. */
import type { Firestore } from '../../../server/db/firestore';
import { notify } from '../../../server/services/notificationService';

export async function tellApprovedEmailTrouble(db: Firestore, { workspaceId, invoiceId, number, unknown, why }: { workspaceId: string; invoiceId: string; number: string; unknown: boolean; why: string }) {
  await notify(db, {
    workspaceId, kind: 'email.not_sent',
    title: unknown ? `It is not known if the email about invoice ${number} went out` : `The email about invoice ${number} was not sent`,
    message: why, eventKey: `email.not_sent:${invoiceId}:${new Date().toISOString()}`, recordId: invoiceId,
  });
}

const STUCK_AFTER_MS = 60 * 60 * 1000;

/** The server stopped between the yes and the sending: said once by the daily job, and never sent by itself. */
export async function tellStuckEmails(db: Firestore, now = Date.now()): Promise<number> {
  let told = 0;
  const rows = await db.collection('emailEvents').where('approved', '==', true).where('event', 'in', ['pending', 'sending']).get();
  for (const row of rows.docs) {
    const claim = row.data();
    if (now - Date.parse(String(claim.timestamp)) < STUCK_AFTER_MS) continue;
    const unknown = claim.event === 'sending';
    await row.ref.update({ event: unknown ? 'ambiguous' : 'failed', error: 'The server stopped before the email was finished.' });
    await tellApprovedEmailTrouble(db, { workspaceId: String(claim.workspaceId), invoiceId: String(claim.invoiceId), number: String(claim.documentNumber ?? claim.invoiceId), unknown, why: '' });
    told += 1;
  }
  return told;
}

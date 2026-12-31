import type { Firestore } from '../../../server/db/firestore';
import { logger } from '../../../server/utils/logger';

/** Shared registration counter: admission and the public status read the same number. */
export const signUpSlotRef = (db: Firestore) => db.collection('admins').doc('registrationSlots');

export async function registrationAccountCount(db: Firestore): Promise<number> {
  const snap = await signUpSlotRef(db).get();
  const used = snap.data()?.used;
  if (typeof used === 'number' && Number.isFinite(used) && used >= 0) return Math.floor(used);
  return Number((await db.collection('users').count().get()).data().count) || 0;
}

/** Reserves one account slot in the shared database before the account is made. */
export async function reserveSignUpSlot(db: Firestore, limit: number): Promise<boolean> {
  const ref = signUpSlotRef(db);
  let baseline = 0;
  const current = await ref.get();
  const saved = current.data()?.used;
  if (!current.exists || typeof saved !== 'number' || !Number.isFinite(saved) || saved < 0) {
    baseline = Number((await db.collection('users').count().get()).data().count) || 0;
  }
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const row = snap.data()?.used;
    const used = typeof row === 'number' && Number.isFinite(row) && row >= 0 ? Math.floor(row) : baseline;
    if (used >= limit) return false;
    tx.set(ref, { used: used + 1, updatedAt: new Date().toISOString() });
    return true;
  });
}

/** Gives one slot back after a definite no-account result or an account deletion. */
export async function releaseSignUpSlot(db: Firestore): Promise<void> {
  const ref = signUpSlotRef(db);
  try {
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) return;
      const used = Math.floor(Number(snap.data()?.used));
      if (Number.isFinite(used) && used > 0) {
        tx.set(ref, { used: used - 1, updatedAt: new Date().toISOString() });
      }
    });
  } catch (error) {
    // Keeping the slot is the safe answer when the release cannot be saved, but it must not pass unseen.
    logger.warn('sign-up slot release failed; the slot stays counted until fixed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

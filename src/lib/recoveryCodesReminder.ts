/**
 * A per-account flag (never the codes themselves) meaning "recovery codes were shown but not confirmed as
 * saved", so a reload or closed tab does not silently finish setup. Storage can be blocked (private mode);
 * then the in-page gate still holds and the flag is simply absent.
 */
const key = (uid: string) => `ledgerflow:recovery-codes-unsaved:${uid}`;

export function readUnsavedCodesFlag(uid: string | undefined): boolean {
  if (!uid) return false;
  try { return localStorage.getItem(key(uid)) === '1'; } catch (e) { console.warn('[recoveryCodesReminder] read failed:', e); return false; }
}

export function writeUnsavedCodesFlag(uid: string | undefined, on: boolean): void {
  if (!uid) return;
  try { if (on) localStorage.setItem(key(uid), '1'); else localStorage.removeItem(key(uid)); } catch (e) { console.warn('[recoveryCodesReminder] write failed:', e); }
}

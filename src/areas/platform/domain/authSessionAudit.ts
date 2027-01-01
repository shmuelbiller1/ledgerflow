/**
 * Tells a real sign-in apart from a resumed tab session and a workspace opened.
 *
 * A fresh sign-in leaves a marker in sessionStorage before the auth listener runs. The first auth
 * result in a tab session is audited; later token refreshes and workspace changes are not.
 */
const FRESH_SIGN_IN_KEY = 'ledgerflow_auth_fresh_signin';
const auditedKey = (uid: string) => `ledgerflow_auth_session_audited_${uid}`;

function tabStorage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** Called by a sign-in method that completed (or started an OAuth redirect) before the auth listener fires. */
export function markFreshSignIn(): void {
  tabStorage()?.setItem(FRESH_SIGN_IN_KEY, '1');
}

/** A cancelled second-factor sign-in must not make the next resumed session look like a real sign-in. */
export function clearFreshSignIn(): void {
  tabStorage()?.removeItem(FRESH_SIGN_IN_KEY);
}

export function isOAuthReturn(search: string): boolean {
  return /[?&]code=/.test(search) && !/[?&]type=recovery/.test(search);
}

/** The event for this auth result, or null when this tab session already recorded it. */
export function sessionStartEvent(
  uid: string,
  search: string = typeof location === 'undefined' ? '' : location.search,
): 'login' | 'session_resumed' | null {
  const storage = tabStorage();
  if (!storage || !uid) return null;
  const markedFresh = storage.getItem(FRESH_SIGN_IN_KEY) === '1';
  if (!markedFresh && storage.getItem(auditedKey(uid)) === '1') return null;
  // An OAuth redirect keeps the marker in sessionStorage. A recovery return is still a resumed
  // session even when that marker survived the redirect; only a real OAuth sign-in return is fresh.
  const recovery = /[?&]type=recovery/.test(search);
  const fresh = !recovery && (markedFresh || isOAuthReturn(search));
  storage.removeItem(FRESH_SIGN_IN_KEY);
  storage.setItem(auditedKey(uid), '1');
  return fresh ? 'login' : 'session_resumed';
}

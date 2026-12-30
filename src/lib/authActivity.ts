/**
 * Browser marks that let the audit trail tell a real sign-in from an existing session resumed
 * and from opening a workspace. Cleared on sign-out; a fresh sign-in mark is consumed once.
 */
const FRESH_KEY = 'lf_auth_fresh_sign_in';
const LOGIN_LOGGED = (uid: string) => `login_logged_${uid}`;
const RESUMED_LOGGED = (uid: string) => `session_resumed_logged_${uid}`;
const WORKSPACE_OPENED = (workspaceId: string, uid: string) => `workspace_opened_${workspaceId}_${uid}`;

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

function clearKeysWithPrefix(s: Storage, prefix: string): void {
  const remove: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const key = s.key(i);
    if (key?.startsWith(prefix)) remove.push(key);
  }
  for (const key of remove) s.removeItem(key);
}

/** Called by every real sign-in path (after the session is established). */
export function markFreshSignIn(uid?: string): void {
  const s = storage();
  if (!s) return;
  clearKeysWithPrefix(s, 'login_logged_');
  clearKeysWithPrefix(s, 'session_resumed_logged_');
  clearKeysWithPrefix(s, 'workspace_opened_');
  s.setItem(FRESH_KEY, uid || '1');
}

export function clearAuthActivityMarks(): void {
  const s = storage();
  if (!s) return;
  s.removeItem(FRESH_KEY);
  clearKeysWithPrefix(s, 'login_logged_');
  clearKeysWithPrefix(s, 'session_resumed_logged_');
  clearKeysWithPrefix(s, 'workspace_opened_');
}

/**
 * Which auth audit events this workspace open should write: a real sign-in once, an existing
 * session resumed once, and a workspace opened once for each workspace in this tab session.
 */
export function workspaceOpenAuditEvents(workspaceId: string, uid: string): Array<'login' | 'session_resumed' | 'workspace_opened'> {
  const s = storage();
  if (!s) return [];
  const events: Array<'login' | 'session_resumed' | 'workspace_opened'> = [];
  const fresh = s.getItem(FRESH_KEY);
  if (fresh && (fresh === uid || fresh === '1')) {
    s.removeItem(FRESH_KEY);
    if (!s.getItem(LOGIN_LOGGED(uid))) {
      s.setItem(LOGIN_LOGGED(uid), 'true');
      events.push('login');
    }
  } else if (!s.getItem(LOGIN_LOGGED(uid)) && !s.getItem(RESUMED_LOGGED(uid))) {
    s.setItem(RESUMED_LOGGED(uid), 'true');
    events.push('session_resumed');
  }
  const wsKey = WORKSPACE_OPENED(workspaceId, uid);
  if (!s.getItem(wsKey)) {
    s.setItem(wsKey, 'true');
    events.push('workspace_opened');
  }
  return events;
}

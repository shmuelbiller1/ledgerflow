import { PARTNER_API_BASE } from '../../../lib/agentPartnerContract';
import { runCommand } from '../../../lib/runCommand';
import { runNamedCommand } from '../../../lib/commandByName';
import { useAuthStore } from '../../../stores/useAuthStore';

/** The plain-language page lives beside the other connections; the technical page stays in Developer. */
export const CONNECT_AI_SETTINGS_TAB = 'connect-ai';

/** Browser funnel steps. "finished" is written only by the server when a connection is really made. */
export type ConnectAiStage = 'seen' | 'started';

/** The same address the server names for an assistant. */
export function defaultAssistantAddress(): string {
  return `${window.location.origin}${PARTNER_API_BASE}/mcp`;
}

/**
 * Counts only how many people reach each step. The server stores a coded person key and the
 * stage, never book data, an email or a workspace name. A failure never blocks the page.
 */
export function recordConnectAiStage(workspaceId: string | null | undefined, stage: ConnectAiStage): void {
  if (!workspaceId) return;
  void runCommand({
    path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/connect-ai/events`,
    method: 'POST',
    body: { stage },
  }).catch(() => undefined);
}

export const connectAiSeenKey = (userId: string | null | undefined, _workspaceId?: string | null | undefined) =>
  `lf_connect_ai_seen_v1:${userId || 'guest'}`;

/** "Seen" is sent once per person and browser. */
export function recordConnectAiSeen(workspaceId: string | null | undefined, userId: string | null | undefined): void {
  if (!workspaceId) return;
  const key = connectAiSeenKey(userId, workspaceId);
  try {
    if (localStorage.getItem(key) === 'seen') return;
    localStorage.setItem(key, 'seen');
  } catch {
    // best-effort: without browser storage the shared overview check still sends one "seen" for this visit.
  }
  recordConnectAiStage(workspaceId, 'seen');
}

const dismissalKey = (userId: string | null | undefined, workspaceId: string | null | undefined) =>
  `lf_connect_ai_prompt_v1:${userId || 'guest'}:${workspaceId || 'default'}`;

export function loadConnectAiDismissed(userId: string | null | undefined, workspaceId: string | null | undefined): boolean {
  try {
    return localStorage.getItem(dismissalKey(userId, workspaceId)) === 'dismissed';
  } catch {
    return false;
  }
}

/** Whether the person's own profile says they hid the suggestion for these books. */
export function profileConnectAiDismissed(profile: unknown, workspaceId: string | null | undefined): boolean {
  const stored = (profile as { connectAiDismissed?: unknown } | null | undefined)?.connectAiDismissed;
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return false;
  return (stored as Record<string, unknown>)[workspaceId || ''] === true;
}

export const CONNECT_AI_DISMISSED_EVENT = 'ledgerflow:connect-ai-dismissed';

export function saveConnectAiDismissed(userId: string | null | undefined, workspaceId: string | null | undefined): boolean {
  let saved: boolean;
  try {
    localStorage.setItem(dismissalKey(userId, workspaceId), 'dismissed');
    saved = true;
  } catch {
    // It stays hidden for this visit when browser storage is unavailable.
    saved = false;
  }
  if (userId && workspaceId) {
    const current = useAuthStore.getState().userProfile;
    if (current?.uid === userId) {
      const stored = (current as { connectAiDismissed?: Record<string, unknown> }).connectAiDismissed || {};
      useAuthStore.setState({
        userProfile: { ...current, connectAiDismissed: { ...stored, [workspaceId]: true } } as typeof current,
      });
    }
    // Kept with the person's own settings, so another phone or browser reads the same answer.
    void runNamedCommand('user.preferences', { connectAiDismissed: { workspaceId, dismissed: true } }).catch(() => undefined);
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new window.Event(CONNECT_AI_DISMISSED_EVENT));
  return saved;
}

export function connectAiDismissalKey(userId: string | null | undefined, workspaceId: string | null | undefined): string {
  return dismissalKey(userId, workspaceId);
}

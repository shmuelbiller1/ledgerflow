import { PARTNER_API_BASE } from '../../../lib/agentPartnerContract';
import { runCommand } from '../../../lib/runCommand';

/** The plain-language page lives beside the other connections; the technical page stays in Developer. */
export const CONNECT_AI_SETTINGS_TAB = 'connect-ai';

export type ConnectAiStage = 'seen' | 'started' | 'finished';

/** The same address the server names for an assistant. */
export function defaultAssistantAddress(): string {
  return `${window.location.origin}${PARTNER_API_BASE}/mcp`;
}

/**
 * Counts only how many people reach each step. The server stores an anonymous person hash and the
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

const dismissalKey = (userId: string | null | undefined, workspaceId: string | null | undefined) =>
  `lf_connect_ai_prompt_v1:${userId || 'guest'}:${workspaceId || 'default'}`;

export function loadConnectAiDismissed(userId: string | null | undefined, workspaceId: string | null | undefined): boolean {
  try {
    return localStorage.getItem(dismissalKey(userId, workspaceId)) === 'dismissed';
  } catch {
    return false;
  }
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
  if (typeof window !== 'undefined') window.dispatchEvent(new window.Event(CONNECT_AI_DISMISSED_EVENT));
  return saved;
}

export function connectAiDismissalKey(userId: string | null | undefined, workspaceId: string | null | undefined): string {
  return dismissalKey(userId, workspaceId);
}

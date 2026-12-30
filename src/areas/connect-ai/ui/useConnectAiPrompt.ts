import { useCallback, useEffect, useState } from 'react';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { runCommand } from '../../../lib/runCommand';
import { useAuthStore } from '../../../stores/useAuthStore';
import type { PartnerGrantPublic } from '../../../lib/agentPartnerContract';
import {
  CONNECT_AI_DISMISSED_EVENT,
  loadConnectAiDismissed,
  profileConnectAiDismissed,
  recordConnectAiSeen,
  saveConnectAiDismissed,
} from './connectAi';

interface PromptCheck {
  connected: boolean;
  checked: boolean;
  failed: boolean;
}

interface PromptEntry extends PromptCheck {
  promise?: Promise<void>;
}

const EMPTY_CHECK: PromptCheck = { connected: false, checked: false, failed: false };
const entries = new Map<string, PromptEntry>();
const listeners = new Map<string, Set<() => void>>();

function readEntry(scope: string): PromptEntry {
  let entry = entries.get(scope);
  if (!entry) {
    entry = { ...EMPTY_CHECK };
    entries.set(scope, entry);
  }
  return entry;
}

function notify(scope: string): void {
  for (const listener of listeners.get(scope) ?? []) listener();
}

function subscribe(scope: string, listener: () => void): () => void {
  let set = listeners.get(scope);
  if (!set) {
    set = new Set();
    listeners.set(scope, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) {
      listeners.delete(scope);
      entries.delete(scope);
    }
  };
}

/** One request for both the line and the card; the two share the same answer while mounted. */
function startCheck(scope: string, workspaceId: string, userId: string): void {
  const entry = readEntry(scope);
  if (entry.promise) return;
  void recordConnectAiSeen(workspaceId, userId);
  entry.promise = runCommand<{ grants?: PartnerGrantPublic[] }>({ path: `/api/v1/workspaces/${workspaceId}/connected-apps` })
    .then(body => {
      if (entries.get(scope) !== entry) return;
      const list = Array.isArray(body.grants) ? body.grants : [];
      entry.connected = list.some(grant => grant.status === 'active');
      entry.failed = false;
      entry.checked = true;
    })
    .catch(() => {
      if (entries.get(scope) !== entry) return;
      // A failure shows nothing, including to someone who is connected.
      entry.connected = false;
      entry.failed = true;
      entry.checked = true;
    })
    .finally(() => {
      if (entries.get(scope) !== entry) return;
      entry.promise = undefined;
      notify(scope);
    });
}

/**
 * The one gentle reminder (a line in "Finish setting up" and a card on Overview). It shows only
 * to an owner with no connected assistant. Dismissal is read again for each person and set of
 * books, kept on the person's own profile (with a browser copy for a quick first paint).
 */
export function useConnectAiPrompt() {
  const role = useCurrentRole();
  const userId = useAuthStore(state => state.user?.uid ?? null);
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const profile = useAuthStore(state => state.userProfile);
  const eligible = role === 'owner' && Boolean(userId && workspaceId);
  const scope = `${userId || 'guest'}:${workspaceId || 'default'}`;
  const [dismissedHere, setDismissedHere] = useState<{ scope: string; value: boolean } | null>(null);
  const [check, setCheck] = useState<{ scope: string; value: PromptCheck }>({ scope, value: EMPTY_CHECK });

  const storedDismissed = profileConnectAiDismissed(profile, workspaceId) || loadConnectAiDismissed(userId, workspaceId);
  const dismissed = (dismissedHere?.scope === scope && dismissedHere.value) || storedDismissed;

  useEffect(() => {
    const refresh = () => {
      const value = profileConnectAiDismissed(useAuthStore.getState().userProfile, workspaceId)
        || loadConnectAiDismissed(userId, workspaceId);
      setDismissedHere({ scope, value });
    };
    window.addEventListener(CONNECT_AI_DISMISSED_EVENT, refresh);
    return () => window.removeEventListener(CONNECT_AI_DISMISSED_EVENT, refresh);
  }, [scope, userId, workspaceId]);

  useEffect(() => {
    if (!eligible || !userId || !workspaceId || dismissed) return undefined;
    const sync = () => setCheck({ scope, value: { ...readEntry(scope) } });
    const unsubscribe = subscribe(scope, sync);
    sync();
    startCheck(scope, workspaceId, userId);
    return unsubscribe;
  }, [eligible, userId, workspaceId, dismissed, scope]);

  const dismiss = useCallback(() => {
    saveConnectAiDismissed(userId, workspaceId);
    setDismissedHere({ scope, value: true });
  }, [scope, userId, workspaceId]);

  const current = check.scope === scope ? check.value : EMPTY_CHECK;
  return {
    show: eligible && !dismissed && current.checked && !current.failed && !current.connected,
    dismiss,
  };
}

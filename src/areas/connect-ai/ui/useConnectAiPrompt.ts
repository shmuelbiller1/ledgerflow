import { useCallback, useEffect, useState } from 'react';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { runCommand } from '../../../lib/runCommand';
import { useAuthStore } from '../../../stores/useAuthStore';
import type { PartnerGrantPublic } from '../../../lib/agentPartnerContract';
import {
  CONNECT_AI_DISMISSED_EVENT,
  loadConnectAiDismissed,
  recordConnectAiStage,
  saveConnectAiDismissed,
} from './connectAi';

/**
 * The one gentle reminder (a line in "Finish setting up" and a card on Overview). It shows only
 * to an owner with no connected assistant. Once dismissed, browser storage keeps it away on later
 * visits for this person and these books.
 */
export function useConnectAiPrompt() {
  const role = useCurrentRole();
  const userId = useAuthStore(state => state.user?.uid ?? null);
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const eligible = role === 'owner' && Boolean(userId && workspaceId);
  const [dismissed, setDismissed] = useState(() => loadConnectAiDismissed(userId, workspaceId));
  const [connected, setConnected] = useState(false);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (!eligible || !workspaceId) return;
    let live = true;
    recordConnectAiStage(workspaceId, 'seen');
    void runCommand<{ grants?: PartnerGrantPublic[] }>({ path: `/api/v1/workspaces/${workspaceId}/connected-apps` })
      .then(body => {
        if (!live) return;
        const active = (Array.isArray(body.grants) ? body.grants : []).some(grant => grant.status === 'active');
        setConnected(active);
        if (active) recordConnectAiStage(workspaceId, 'finished');
      })
      .catch(() => { if (live) setConnected(false); })
      .finally(() => { if (live) setChecked(true); });
    return () => { live = false; };
  }, [eligible, workspaceId]);

  useEffect(() => {
    const hide = () => setDismissed(true);
    window.addEventListener(CONNECT_AI_DISMISSED_EVENT, hide);
    return () => window.removeEventListener(CONNECT_AI_DISMISSED_EVENT, hide);
  }, []);

  const dismiss = useCallback(() => {
    saveConnectAiDismissed(userId, workspaceId);
    setDismissed(true);
  }, [userId, workspaceId]);

  return {
    show: eligible && checked && !connected && !dismissed,
    dismiss,
  };
}

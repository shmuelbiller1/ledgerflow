import type { LedgerKey } from '../lib/ledgerCollections';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useScreenDataHealth } from './useScreenDataHealth';

/** Keep old books out of reports; the sample is ready only after its seed has been published. */
export function useCurrentReportReadiness(keys: readonly LedgerKey[]) {
  const workspace = useAuthStore(s => s.currentWorkspaceId);
  const guest = useAuthStore(s => s.isGuest && !s.user);
  const loadedWorkspace = useDataNeedsStore(s => s.loadedWorkspaceId);
  const loaded = useDataNeedsStore(s => s.loaded);
  const health = useScreenDataHealth(keys);
  const current = !!workspace && loadedWorkspace === workspace;
  return { current, ready: current && health.ready && (!guest || keys.every(key => loaded[key])), health };
}

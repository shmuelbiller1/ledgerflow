import { useAuthStore } from '../stores/useAuthStore';
import { useCurrentRole } from './useCurrentRole';
import { bookCurrencyFrom } from '../lib/bookCurrency';
import { guestSession } from '../lib/db/guestDatabase';
import { FLO_RECORDING, floRecordingOn, floRecordingSwitch, type FloRecordingSwitch } from '../lib/floRecording';
import type { RecordingGroup } from '../lib/recordingRules';
import { runCommand } from '../lib/runCommand';

/** What the owner sends for Flo or for a connected app. */
export interface RecordingChange { enabled: boolean; askAboveCents?: number; askAbovePerDayCents?: number | null; groups?: RecordingGroup[] }

/** Flo's switch of these books, the same one wherever it is shown. Null without a server that keeps it. */
export function useFloRecording() {
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const isOwner = useCurrentRole() === 'owner';
  if (!workspace?.id || guestSession()) return null;
  const save = async (change: RecordingChange): Promise<void> => {
    const { recording } = await runCommand<{ recording: FloRecordingSwitch }>({ path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/flo/recording`, method: 'PATCH', body: change });
    // patch the store as it is now: the person may have signed out or switched books meanwhile
    const { workspaces, setWorkspaces } = useAuthStore.getState();
    if (workspaces.some(w => w.id === workspace.id)) {
      setWorkspaces(workspaces.map(w => (w.id === workspace.id ? { ...w, scheduledWorkflows: { ...w.scheduledWorkflows, [FLO_RECORDING]: recording } } : w)));
    }
  };
  return { workspaceId: workspace.id, home: bookCurrencyFrom(workspace as never) ?? '', isOwner, stored: floRecordingSwitch(workspace), on: floRecordingOn(workspace as never), save };
}

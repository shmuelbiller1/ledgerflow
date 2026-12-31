import { workspaceEditSession } from './guestActor';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { assertProjectRenameSafe } from '../areas/work/domain/projectRenameGuard';
import { jobNameOnScreen } from '../areas/work/ui/jobNameOnScreen';
import { doc, getDoc } from './db/firestore';
import { saveRecordFields } from './recordWrites';
import { db } from '../firebase';
import type { DetailAdapter } from './recordDetails';
export const recordDetailsAdapter: DetailAdapter = {
  session: () => workspaceEditSession(useAuthStore.getState()),
  // the server takes the older entries along with a new name; a sample kept in this browser cannot
  guardProjectRename: (_target, oldName) => { if (!recordDetailsAdapter.session()?.sampleSession) return; const state = useLedgerStore.getState(); assertProjectRenameSafe(oldName, state.transactions, !!state.truncatedCollections.transactions || !useDataNeedsStore.getState().loaded.transactions || !!useDataNeedsStore.getState().failed.transactions); },
  read: async target => { const snap = await getDoc(doc(db, target.kind, target.id)); return snap.exists() ? snap.data() : undefined; },
  update: async (target, sent, expected, workspaceId) => { const session = recordDetailsAdapter.session();
    const job = target.kind === 'projects' && sent.name ? jobNameOnScreen(sent.name, target.id) : null;
    const changes = job ? { ...sent, name: job.name } : { ...sent };
    await saveRecordFields(workspaceId, target.kind, target.id, changes, expected);
    if (job) changes.name = await job.saved(() => recordDetailsAdapter.read(target));
    const current = recordDetailsAdapter.session();
    if (current && current.uid === session?.uid && current.workspaceId === session.workspaceId && current.sampleSession === session.sampleSession) { useLedgerStore.setState(state => ({ [target.kind]: state[target.kind].map(record => record.id === target.id ? { ...record, ...changes } : record) })); }
    return changes; },
};

import { shellWords } from '../locales/areas/shell-words';
import { recordShared } from '../locales/areas/record-shared';
/** Nonfinancial metadata only. Posting, balances, prices and quantities are deliberately absent. */
export const RECORD_DETAIL_FIELDS = {
  customers: ['name', 'email', 'phone', 'address', 'notes'],
  vendors: ['name', 'email', 'phone', 'address', 'category'],
  projects: ['name', 'description'],
  inventory: ['name', 'sku', 'description'],
} as const;
export type DetailKind = keyof typeof RECORD_DETAIL_FIELDS;
export interface DetailTarget { kind: DetailKind; id: string }
export type DetailData = Record<string, unknown>;
export interface DetailSession { sampleSession?: object; uid: string; workspaceId: string; writable: boolean }
export interface DetailAdapter {
  session(): DetailSession | null;
  guardProjectRename?(target: DetailTarget, oldName: string): void;
  read(target: DetailTarget): Promise<DetailData | undefined>;
  /** Answers the fields as they were saved, where that is not what was sent (a taken project name gets a number). `expected` is the baseline the person was shown; the server refuses a field that has moved since. */
  update(
    target: DetailTarget,
    changes: Record<string, string>,
    expected: Record<string, string>,
    workspaceId: string,
  ): Promise<Record<string, string> | void>;
}
function guard(adapter: DetailAdapter, session: DetailSession, write: boolean) {
  const current = adapter.session();
  if (!current || current.uid !== session.uid || current.workspaceId !== session.workspaceId || current.sampleSession !== session.sampleSession) throw new Error(shellWords.t('recordDetails.workspaceSignedUserChangedReopen'));
  if (write && !current.writable) throw new Error(shellWords.t('recordDetails.yourCurrentWorkspaceRoleCannot'));
}
export async function loadRecordDetails(adapter: DetailAdapter, target: DetailTarget): Promise<DetailData> {
  const session = adapter.session();
  if (!session) throw new Error(shellWords.t('recordDetails.signSelectWorkspaceEditDetails'));
  const record = await adapter.read(target); guard(adapter, session, false);
  if (!record || record.workspaceId !== session.workspaceId) throw new Error(shellWords.t('inlineRecordFields.recordUnavailableCurrentWorkspace'));
  return record;
}
export async function saveRecordDetails(adapter: DetailAdapter, target: DetailTarget, baseline: DetailData, draft: Record<string, string>): Promise<DetailData> {
  const session = adapter.session();
  if (!session) throw new Error(shellWords.t('recordDetails.signSelectWorkspaceEditDetails'));
  guard(adapter, session, true);
  if (!draft.name?.trim()) throw new Error(recordShared.t('editableValues.nameRequired'));
  const changes: Record<string, string> = {};
  for (const key of RECORD_DETAIL_FIELDS[target.kind]) {
    if (!(key in draft)) continue;
    if (draft[key].length > 10000) throw new Error(shellWords.t('recordDetails.tooLong', { key }));
    if (draft[key] !== String(baseline[key] ?? '')) changes[key] = draft[key];
  }
  const latest = await adapter.read(target); guard(adapter, session, true);
  if (!latest || latest.workspaceId !== session.workspaceId || baseline.workspaceId !== session.workspaceId) throw new Error(shellWords.t('inlineRecordFields.recordUnavailableCurrentWorkspace'));
  for (const key of Object.keys(changes)) if (String(latest[key] ?? '') !== String(baseline[key] ?? '')) throw new Error(shellWords.t('recordDetails.someoneChangedTheseDetailsReopen'));
  if (target.kind === 'projects' && 'name' in changes) {
    if (!adapter.guardProjectRename) throw new Error(shellWords.t('recordDetails.projectRenamingNeedsCheckedReference'));
    adapter.guardProjectRename(target, String(latest.name ?? ''));
  }
  if (Object.keys(changes).length) {
    // the baseline the person read travels with the change: the compare the two reads above make is now also made
    // inside the transaction that writes, so the last window between them is closed
    const expected: Record<string, string> = {};
    for (const key of Object.keys(changes)) expected[key] = String(baseline[key] ?? '');
    Object.assign(changes, await adapter.update(target, changes, expected, session.workspaceId));
    guard(adapter, session, true);
  }
  return { ...latest, ...changes };
}

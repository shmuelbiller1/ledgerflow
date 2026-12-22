import crypto from 'crypto';
import type { Firestore, Transaction } from '../db/firestore';
import { lineMergesProblem } from '../reports/groupAccounts';
import { GROUP_ID, groupProblem, keptRatesProblem, MAX_GROUP_SHARES, MAX_GROUPS, MAX_KEPT_RATES, ratesKey, structureProblem, type WorkspaceGroup } from '../../lib/workspaceGroups';

export class WorkspaceGroupError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'WorkspaceGroupError';
  }
}

export interface GroupCreateInput {
  uid: string;
  name: string;
  workspaceIds: string[];
  parentId?: string | null;
  ownership?: Record<string, number>;
  investments?: Record<string, string>;
  acquired?: Record<string, string>;
}

export interface GroupUpdateInput {
  uid: string;
  groupId: string;
  name?: string;
  workspaceIds?: string[];
  parentId?: string | null;
  ownership?: Record<string, number>;
  investments?: Record<string, string>;
  acquired?: Record<string, string>;
}

export interface GroupShareInput { uid: string; email?: string; groupId: string; withUid: string; withEmail: string }
export interface GroupUnshareInput { uid: string; groupId: string; withUid: string }
export interface GroupDeleteInput { uid: string; groupId: string }

export interface GroupKeepRatesInput {
  uid: string;
  groupId: string;
  reportCurrency: string;
  startDate: string;
  endDate: string;
  rates: Record<string, { closing: number; average: number; historical: number }>;
}

export interface GroupLineMergesInput { uid: string; groupId: string; merges: unknown }

export async function openable(db: Firestore, uid: string): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const snap of [
    await db.collection('workspaces').where('uid', '==', uid).get(),
    await db.collection('workspaces').where('members', 'array-contains', uid).get(),
  ]) {
    snap.docs.forEach(d => { if (!d.data()?.deletedAt) ids.add(d.id); });
  }
  return ids;
}

const sharedList = (data: Record<string, unknown>) => (Array.isArray(data.sharedWith) ? data.sharedWith as string[] : []);

const shown = (id: string, data: Record<string, unknown>, open: Set<string>, uid?: string): WorkspaceGroup => ({
  id,
  name: String(data.name || ''),
  ...(uid && data.ownerUid !== uid
    ? { mine: false, sharedBy: String(data.ownerEmail || 'its owner') }
    : { mine: true, sharedWith: sharedList(data).map(u => ({ uid: u, email: String((data.sharedEmails as Record<string, string> | undefined)?.[u] || u) })) }),
  workspaceIds: (Array.isArray(data.workspaceIds) ? data.workspaceIds as string[] : []).filter(w => open.has(w)),
  ...(typeof data.parentId === 'string' && open.has(data.parentId) ? { parentId: data.parentId } : {}),
  ...(data.ownership && typeof data.ownership === 'object'
    ? { ownership: Object.fromEntries(Object.entries(data.ownership as Record<string, number>).filter(([w]) => open.has(w))) }
    : {}),
  ...(data.investments && typeof data.investments === 'object'
    ? { investments: Object.fromEntries(Object.entries(data.investments as Record<string, string>).filter(([w]) => open.has(w))) }
    : {}),
  ...(data.acquired && typeof data.acquired === 'object'
    ? { acquired: Object.fromEntries(Object.entries(data.acquired as Record<string, string>).filter(([w]) => open.has(w))) }
    : {}),
  ...(data.rates && typeof data.rates === 'object' ? { rates: data.rates as WorkspaceGroup['rates'] } : {}),
  ...(data.createdAt ? { createdAt: String(data.createdAt) } : {}),
  ...(data.updatedAt ? { updatedAt: String(data.updatedAt) } : {}),
});

export async function listGroups(db: Firestore, uid: string): Promise<WorkspaceGroup[]> {
  const open = await openable(db, uid);
  const own = await db.collection('workspaceGroups').where('ownerUid', '==', uid).get();
  const shared = await db.collection('workspaceGroups').where('sharedWith', 'array-contains', uid).get();
  return [...own.docs, ...shared.docs].map(d => shown(d.id, d.data() || {}, open, uid))
    .sort((a, b) => Number(b.mine !== false) - Number(a.mine !== false) || a.name.localeCompare(b.name));
}

export const canReadGroup = (data: Record<string, unknown> | undefined, uid: string) => Boolean(data && (data.ownerUid === uid || sharedList(data).includes(uid)));

export interface ReadableGroup {
  group: Record<string, unknown>;
  open: Set<string>;
  ids: string[];
  shown: string[];
  self: string | null;
}

export async function resolveReadableGroup(db: Firestore, uid: string, groupId: string): Promise<ReadableGroup | null> {
  const open = await openable(db, uid);
  const self = groupId.startsWith('ws:') ? groupId.slice(3) : null;
  let group: Record<string, unknown> | undefined;
  if (self) {
    if (!open.has(self)) return null;
    group = { ownerUid: uid, name: String((await db.collection('workspaces').doc(self).get()).data()?.name || self), workspaceIds: [self] };
  } else {
    group = (await db.collection('workspaceGroups').doc(groupId).get()).data();
    if (!group || !canReadGroup(group, uid)) return null;
  }
  const ids = Array.isArray(group.workspaceIds) ? group.workspaceIds as string[] : [];
  return { group, open, ids, shown: ids.filter(id => open.has(id)), self };
}

const refuseUnopenable = (workspaceIds: string[], open: Set<string>) => {
  const unknown = workspaceIds.find(id => !open.has(id));
  if (unknown) throw new WorkspaceGroupError(404, `Workspace ${unknown} not found`);
};

export async function prepareShareGroup(db: Firestore, input: GroupShareInput): Promise<Set<string>> {
  if (!GROUP_ID.test(input.groupId)) throw new WorkspaceGroupError(404, 'Group not found');
  if (input.withUid === input.uid) throw new WorkspaceGroupError(400, 'The group is already yours');
  return openable(db, input.uid);
}

export interface GroupShareResult { group: WorkspaceGroup; changed: boolean; withUid: string }

export async function shareGroupInTransaction(db: Firestore, t: Transaction, input: GroupShareInput, open: Set<string>): Promise<GroupShareResult> {
  const ref = db.collection('workspaceGroups').doc(input.groupId);
  const data = (await t.get(ref)).data();
  if (!data || data.ownerUid !== input.uid) throw new WorkspaceGroupError(404, 'Group not found');
  const list = sharedList(data);
  if (list.includes(input.withUid)) return { group: shown(input.groupId, data, open, input.uid), changed: false, withUid: input.withUid };
  if (list.length >= MAX_GROUP_SHARES) throw new WorkspaceGroupError(400, `A group is shared with ${MAX_GROUP_SHARES} people at most`);
  const next = {
    ...data, sharedWith: [...list, input.withUid], sharedEmails: { ...((data.sharedEmails as Record<string, string>) || {}), [input.withUid]: input.withEmail },
    ...(input.email ? { ownerEmail: input.email } : {}), updatedAt: new Date().toISOString(),
  };
  t.set(ref, next);
  return { group: shown(input.groupId, next, open, input.uid), changed: true, withUid: input.withUid };
}

export async function shareGroup(db: Firestore, input: GroupShareInput): Promise<WorkspaceGroup> {
  const open = await prepareShareGroup(db, input);
  return (await db.runTransaction(t => shareGroupInTransaction(db, t, input, open))).group;
}

export async function prepareUnshareGroup(input: GroupUnshareInput): Promise<void> {
  if (!GROUP_ID.test(input.groupId)) throw new WorkspaceGroupError(404, 'Group not found');
}

export interface GroupUnshareResult {
  changed: boolean;
  removedEmail?: string;
  left: boolean;
}

export async function unshareGroupInTransaction(db: Firestore, t: Transaction, input: GroupUnshareInput): Promise<GroupUnshareResult> {
  const ref = db.collection('workspaceGroups').doc(input.groupId);
  const data = (await t.get(ref)).data();
  const leaving = input.withUid === input.uid && sharedList(data || {}).includes(input.uid);
  if (!data || (data.ownerUid !== input.uid && !leaving)) throw new WorkspaceGroupError(404, 'Group not found');
  const list = sharedList(data);
  const emails = { ...((data.sharedEmails as Record<string, string>) || {}) };
  const removedEmail = data.ownerUid === input.uid && typeof emails[input.withUid] === 'string' ? emails[input.withUid] : undefined;
  delete emails[input.withUid];
  t.set(ref, { ...data, sharedWith: list.filter(u => u !== input.withUid), sharedEmails: emails, updatedAt: new Date().toISOString() });
  return { changed: list.includes(input.withUid), ...(removedEmail ? { removedEmail } : {}), left: leaving };
}

export async function unshareGroup(db: Firestore, input: GroupUnshareInput): Promise<void> {
  await prepareUnshareGroup(input);
  await db.runTransaction(t => unshareGroupInTransaction(db, t, input));
}

export async function prepareCreateGroup(db: Firestore, input: GroupCreateInput): Promise<Set<string>> {
  const problem = groupProblem(input) || structureProblem(input);
  if (problem) throw new WorkspaceGroupError(400, problem);
  const open = await openable(db, input.uid);
  refuseUnopenable(input.workspaceIds, open);
  const existing = await db.collection('workspaceGroups').where('ownerUid', '==', input.uid).get();
  if (existing.size >= MAX_GROUPS) throw new WorkspaceGroupError(400, `${MAX_GROUPS} groups at most: remove one first`);
  return open;
}

export function newGroupRecord(input: GroupCreateInput, id: string, now = new Date().toISOString()): Record<string, unknown> {
  return {
    ownerUid: input.uid, name: input.name.trim(), workspaceIds: input.workspaceIds,
    ...(input.parentId ? { parentId: input.parentId, ownership: input.ownership || {}, investments: input.investments || {}, acquired: input.acquired || {} } : {}),
    createdAt: now, updatedAt: now,
  };
}

export async function createGroupInTransaction(db: Firestore, t: Transaction, input: GroupCreateInput, open: Set<string>): Promise<WorkspaceGroup> {
  const id = `grp_${crypto.randomBytes(10).toString('hex')}`;
  const data = newGroupRecord(input, id);
  t.create(db.collection('workspaceGroups').doc(id), data);
  return shown(id, data, open);
}

export async function createGroup(db: Firestore, input: GroupCreateInput): Promise<WorkspaceGroup> {
  const open = await prepareCreateGroup(db, input);
  return db.runTransaction(t => createGroupInTransaction(db, t, input, open));
}

export async function prepareUpdateGroup(db: Firestore, input: GroupUpdateInput): Promise<Set<string>> {
  if (!GROUP_ID.test(input.groupId)) throw new WorkspaceGroupError(404, 'Group not found');
  const problem = groupProblem(input);
  if (problem) throw new WorkspaceGroupError(400, problem);
  return openable(db, input.uid);
}

export interface GroupUpdateResult {
  group: WorkspaceGroup;
  previous: Partial<Pick<GroupUpdateInput, 'name' | 'workspaceIds' | 'parentId' | 'ownership' | 'investments' | 'acquired'>>;
}

export async function updateGroupInTransaction(db: Firestore, t: Transaction, input: GroupUpdateInput, open: Set<string>): Promise<GroupUpdateResult> {
  const ref = db.collection('workspaceGroups').doc(input.groupId);
  const data = (await t.get(ref)).data();
  if (!data || data.ownerUid !== input.uid) throw new WorkspaceGroupError(404, 'Group not found');
  const before = Array.isArray(data.workspaceIds) ? data.workspaceIds as string[] : [];
  const openOnly = <T>(value: Record<string, T> | undefined): Record<string, T> =>
    Object.fromEntries(Object.entries(value || {}).filter(([w]) => open.has(w)));
  const storedParent = typeof data.parentId === 'string' ? data.parentId : null;
  const previous: GroupUpdateResult['previous'] = {
    ...(input.name !== undefined ? { name: String(data.name || '') } : {}),
    ...(input.workspaceIds !== undefined ? { workspaceIds: before.filter(w => open.has(w)) } : {}),
    ...(input.parentId !== undefined ? { parentId: storedParent && open.has(storedParent) ? storedParent : null } : {}),
    ...(input.ownership !== undefined ? { ownership: openOnly(data.ownership as Record<string, number> | undefined) } : {}),
    ...(input.investments !== undefined ? { investments: openOnly(data.investments as Record<string, string> | undefined) } : {}),
    ...(input.acquired !== undefined ? { acquired: openOnly(data.acquired as Record<string, string> | undefined) } : {}),
  };
  let workspaceIds = before;
  if (input.workspaceIds) {
    refuseUnopenable(input.workspaceIds.filter(id => !before.includes(id)), open);
    const hidden = before.filter(id => !open.has(id));
    workspaceIds = [...input.workspaceIds, ...hidden.filter(id => !input.workspaceIds!.includes(id))];
  }
  const parentId = input.parentId !== undefined ? input.parentId : (typeof data.parentId === 'string' ? data.parentId : null);
  if (input.parentId !== undefined && input.parentId !== null && input.parentId !== data.parentId) refuseUnopenable([input.parentId], open);
  const stored = Object.entries((data.ownership as Record<string, number>) || {}).filter(([w]) => workspaceIds.includes(w) && w !== parentId);
  const ownership = parentId
    ? (input.ownership ? { ...Object.fromEntries(stored.filter(([w]) => !open.has(w))), ...input.ownership } : Object.fromEntries(stored))
    : input.ownership;
  const storedInv = data.parentId === parentId ? Object.entries((data.investments as Record<string, string>) || {}).filter(([w]) => workspaceIds.includes(w) && w !== parentId) : [];
  const investments = parentId
    ? (input.investments ? { ...Object.fromEntries(storedInv.filter(([w]) => !open.has(w))), ...input.investments } : Object.fromEntries(storedInv))
    : input.investments;
  const storedDays = data.parentId === parentId ? Object.entries((data.acquired as Record<string, string>) || {}).filter(([w]) => workspaceIds.includes(w) && w !== parentId) : [];
  const acquired = parentId
    ? (input.acquired ? { ...Object.fromEntries(storedDays.filter(([w]) => !open.has(w))), ...input.acquired } : Object.fromEntries(storedDays))
    : input.acquired;
  const structure = structureProblem({ workspaceIds, parentId, ownership, investments, acquired });
  if (structure) throw new WorkspaceGroupError(400, structure);
  const { parentId: _p, ownership: _o, investments: _i, acquired: _a, ...rest } = data;
  const next = {
    ...rest, ...(input.name !== undefined ? { name: input.name.trim() } : {}), workspaceIds,
    ...(parentId ? { parentId, ownership, investments, acquired } : {}), updatedAt: new Date().toISOString(),
  };
  t.set(ref, next);
  return { group: shown(input.groupId, next, open), previous };
}

export async function updateGroup(db: Firestore, input: GroupUpdateInput): Promise<WorkspaceGroup> {
  const open = await prepareUpdateGroup(db, input);
  return (await db.runTransaction(t => updateGroupInTransaction(db, t, input, open))).group;
}

export function prepareDeleteGroup(input: GroupDeleteInput): void {
  if (!GROUP_ID.test(input.groupId)) throw new WorkspaceGroupError(404, 'Group not found');
}

export async function deleteGroupInTransaction(db: Firestore, t: Transaction, input: GroupDeleteInput): Promise<{ name: string }> {
  const ref = db.collection('workspaceGroups').doc(input.groupId);
  const data = (await t.get(ref)).data();
  if (!data || data.ownerUid !== input.uid) throw new WorkspaceGroupError(404, 'Group not found');
  t.delete(ref);
  return { name: String(data.name || '') };
}

export async function deleteGroup(db: Firestore, input: GroupDeleteInput): Promise<void> {
  prepareDeleteGroup(input);
  await db.runTransaction(t => deleteGroupInTransaction(db, t, input));
}

export async function prepareKeepRates(db: Firestore, input: GroupKeepRatesInput): Promise<Set<string>> {
  if (!GROUP_ID.test(input.groupId)) throw new WorkspaceGroupError(404, 'Group not found');
  const problem = keptRatesProblem(input);
  if (problem) throw new WorkspaceGroupError(400, problem);
  return openable(db, input.uid);
}

export interface GroupKeepRatesResult {
  group: WorkspaceGroup;
  previousRates?: Record<string, { closing: number; average: number; historical: number }>;
}

export async function keepRatesInTransaction(db: Firestore, t: Transaction, input: GroupKeepRatesInput, open: Set<string>): Promise<GroupKeepRatesResult> {
  const ref = db.collection('workspaceGroups').doc(input.groupId);
  const data = (await t.get(ref)).data();
  if (!data || data.ownerUid !== input.uid) throw new WorkspaceGroupError(404, 'Group not found');
  const key = ratesKey(input.reportCurrency, input.startDate, input.endDate);
  const previousRates = ((data.rates as WorkspaceGroup['rates']) || {})[key];
  const all = { ...((data.rates as WorkspaceGroup['rates']) || {}), [key]: input.rates };
  const byEnd = (k: string) => `${k.split(':')[2]}:${k.split(':')[1]}`;
  const kept = Object.fromEntries(Object.entries(all).sort(([a], [b]) => byEnd(b).localeCompare(byEnd(a))).slice(0, MAX_KEPT_RATES));
  const next = { ...data, rates: kept, updatedAt: new Date().toISOString() };
  t.set(ref, next);
  return { group: shown(input.groupId, next, open), ...(previousRates ? { previousRates } : {}) };
}

export async function keepRates(db: Firestore, input: GroupKeepRatesInput): Promise<WorkspaceGroup> {
  const open = await prepareKeepRates(db, input);
  return (await db.runTransaction(t => keepRatesInTransaction(db, t, input, open))).group;
}

export function prepareSetLineMerges(input: GroupLineMergesInput): void {
  if (!GROUP_ID.test(input.groupId)) throw new WorkspaceGroupError(404, 'Group not found');
  const problem = lineMergesProblem(input.merges);
  if (problem) throw new WorkspaceGroupError(400, problem);
}

export interface GroupLineMergesResult {
  merges: Record<string, string>;
  previous?: Record<string, string>;
}

export async function setLineMergesInTransaction(db: Firestore, t: Transaction, input: GroupLineMergesInput): Promise<GroupLineMergesResult> {
  const merges = input.merges as Record<string, string>;
  const ref = db.collection('workspaceGroups').doc(input.groupId);
  const data = (await t.get(ref)).data();
  if (!data || data.ownerUid !== input.uid) throw new WorkspaceGroupError(404, 'Group not found');
  const previous = data.lineMerges as Record<string, string> | undefined;
  t.set(ref, { ...data, lineMerges: merges, updatedAt: new Date().toISOString() });
  return { merges, ...(previous ? { previous } : {}) };
}

export async function setLineMerges(db: Firestore, input: GroupLineMergesInput): Promise<Record<string, string>> {
  prepareSetLineMerges(input);
  return (await db.runTransaction(t => setLineMergesInTransaction(db, t, input))).merges;
}

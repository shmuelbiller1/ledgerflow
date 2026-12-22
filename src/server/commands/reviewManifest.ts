/**
 * Section F (#1470 F01-F08): scale approval on top of the section B acceptance path.
 *
 * A person freezes a selection once. The manifest records each candidate's version, order, source,
 * amounts, bounded preview, dependencies, policy and identities. Each later group approval
 * re-reads the live sandbox, compares every frozen candidate with the live step, excludes anything
 * that changed or disappeared, and only then calls the same `reviewSandbox` acceptance used by
 * section B. The receipt says what was frozen, what changed since the freeze, and what was accepted.
 *
 * Grouping is per workspace first (the safe default). A cross-workspace manifest is refused unless
 * the caller explicitly approves cross-workspace groups, and every group still needs its own call.
 * Money movement, payroll approval, filing and access changes are rejected from generic bulk work.
 */
import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { getDb, type Firestore } from '../db/firestore';
import { CommandRefusal } from '../utils/commandExecutor';
import { requestUser } from '../auth/requestUser';
import { reviewSandbox, type SandboxReviewIntent } from './sandboxReview';
import type { ReviewReceipt, ReviewStep, StepPreview } from '../../lib/sandboxReviewContract';

export const MANIFEST_GROUP_MAX_STEPS = 50; // same bound as the section B acceptance batch
export const MANIFEST_DEFAULT_TTL_SECONDS = 15 * 60;
export const MANIFEST_MAX_TTL_SECONDS = 24 * 60 * 60;
const FORBIDDEN_COMMANDS = new Set([
  'bill.pay', 'invoice.pay', 'payment.create', 'payroll.approve', 'payroll.run', 'tax.file', 'filing.submit',
  'member.invite', 'member.role', 'member.remove', 'workspace.share', 'apikey.create',
]);

export interface ManifestScope {
  workspaceId: string;
  sandboxId: string;
}

export interface ManifestSource {
  kind: string;
  id?: string;
  collectionId?: string;
  stepId?: string;
}

export interface ManifestCandidate {
  itemId: string;
  workspaceId: string;
  stepId: string;
  position: number;
  order: number;
  command: string;
  /** Version of the whole step when frozen; any later edit to that step changes it. */
  version: string;
  recordId: { collectionId: string; id: string } | null;
  source: ManifestSource;
  amountCents: number;
  currency: string;
  effects: unknown[];
  preview: BoundedPreview;
  dependencies: Array<{ collectionId: string; id?: string; written?: boolean }>;
  actorUid: string;
  preparer: string;
  reviewerUid: string | null;
  clientId: string | null;
  ruleVersion: string;
  policyVersion: string;
}

export interface BoundedPreview {
  title: string;
  lines: string[];
  effects: unknown[];
  entityId?: string;
  postingBasis?: string;
  effectiveDate?: string;
  lineCount: number;
  effectCount: number;
}

export interface ManifestGroup {
  groupId: string;
  workspaceId: string;
  stepIds: string[];
  itemIds: string[];
  /** Later groups cannot run before this one when a dependency crosses a split boundary. */
  blockedBy: string[];
}

export interface ReviewManifest {
  id: string;
  workspaceId: string;
  workspaceIds: string[];
  crossWorkspace: boolean;
  sandboxId: string;
  actorUid: string;
  preparer: string;
  reviewerUid: string | null;
  clientId: string | null;
  ruleVersion: string;
  policyVersion: string;
  createdAt: string;
  expiresAt: string;
  selectionDigest: string;
  items: ManifestCandidate[];
  frozenSteps: Record<string, { version: string; command: string; position: number }>;
  groups: ManifestGroup[];
  receipts: ManifestReceipt[];
  groupStates: Record<string, 'pending' | 'accepted' | 'paused' | 'uncertain'>;
}

export interface ManifestChange {
  itemId: string;
  stepId: string;
  kind: 'changed' | 'removed';
  frozenVersion: string;
  liveVersion: string | null;
  command: string;
  position: number;
}

export interface ManifestReceipt {
  manifestId: string;
  groupId: string;
  workspaceId: string;
  status: 'accepted' | 'paused' | 'uncertain';
  reason: string | null;
  decidedBy: string | null;
  decidedAt: string;
  frozen: {
    digest: string;
    itemCount: number;
    stepCount: number;
    itemIds: string[];
    stepIds: string[];
    amountCents: number;
    currency: string;
    order: string[];
  };
  changedSinceFreeze: ManifestChange[];
  acceptedSteps: string[];
  skipped: ReviewReceipt['skipped'];
  amounts: ReviewReceipt['amounts'];
  outcomes: string[];
  delivery: ReviewReceipt['delivery'];
  sandboxReceipt: ReviewReceipt | null;
  note: string;
}

export interface FreezeManifestInput {
  sandboxId: string;
  stepIds?: string[];
  preparer?: string;
  reviewerUid?: string | null;
  clientId?: string | null;
  ruleVersion?: string;
  policyVersion?: string;
  sourceByStep?: Record<string, ManifestSource>;
  ttlSeconds?: number;
  crossWorkspaceApproved?: boolean;
  now?: Date;
}

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  const row = value as Record<string, unknown>;
  return `{${Object.keys(row).sort().map(k => `${JSON.stringify(k)}:${stable(row[k])}`).join(',')}}`;
}

export function stepVersion(step: Pick<ReviewStep, 'command' | 'input' | 'position' | 'preview' | 'recordIds' | 'inverse'> & { dependencies?: unknown }): string {
  return createHash('sha256').update(stable({
    command: step.command, input: step.input, position: step.position, preview: step.preview,
    recordIds: step.recordIds || [], inverse: step.inverse || null, dependencies: step.dependencies || [],
  })).digest('hex');
}

function boundedPreview(preview: StepPreview): BoundedPreview {
  const lines = Array.isArray(preview.lines) ? preview.lines.map(String) : [];
  const effects = Array.isArray(preview.effects) ? preview.effects : [];
  return {
    title: String(preview.title || ''),
    lines: lines.slice(0, 8),
    effects: effects.slice(0, 8),
    ...(preview.entityId ? { entityId: String(preview.entityId) } : {}),
    ...(preview.postingBasis ? { postingBasis: String(preview.postingBasis) } : {}),
    ...(preview.effectiveDate ? { effectiveDate: String(preview.effectiveDate) } : {}),
    lineCount: lines.length,
    effectCount: effects.length,
  };
}

function amountOf(preview: StepPreview): number {
  if (Array.isArray(preview.accounts) && preview.accounts.length > 0) {
    return preview.accounts.reduce((sum, account) => sum + Math.abs(Number(account.amountCents) || 0), 0);
  }
  const effects = Array.isArray(preview.effects) ? preview.effects : [];
  const walk = (value: unknown): number => {
    if (!value || typeof value !== 'object') return 0;
    if (Array.isArray(value)) return value.reduce((sum, entry) => sum + walk(entry), 0);
    const row = value as Record<string, unknown>;
    return Object.entries(row).reduce((sum, [key, entry]) =>
      sum + (/amountCents$|^amount$|^total$/.test(key) && typeof entry === 'number' && Number.isFinite(entry) ? Math.abs(entry) : walk(entry)), 0);
  };
  return walk(effects);
}

function sourceOf(step: ReviewStep, record: ManifestCandidate['recordId'], scope: ManifestScope, given?: ManifestSource): ManifestSource {
  if (given) return given;
  if (record) return { kind: 'record', id: record.id, collectionId: record.collectionId, stepId: step.id };
  return { kind: 'step', id: step.id, stepId: step.id, collectionId: `sandbox:${scope.sandboxId}` };
}

/** Pure freeze: deterministic items, digest, expiry and grouping. No database or request. */
export function createFrozenManifest(input: {
  id: string; workspaceId: string; workspaceIds: string[]; scope: ManifestScope; steps: ReviewStep[];
  selectedStepIds: string[]; actorUid: string; preparer: string; reviewerUid: string | null; clientId: string | null;
  currency: string; ruleVersion: string; policyVersion: string; sourceByStep?: Record<string, ManifestSource>;
  createdAt: Date; ttlSeconds: number; crossWorkspaceApproved: boolean;
}): ReviewManifest {
  const selectedSet = new Set(input.selectedStepIds);
  const selected = input.steps.filter(step => selectedSet.has(step.id)).sort((a, b) => a.position - b.position);
  if (selected.length === 0) throw new CommandRefusal('Choose at least one item to freeze', 400, 'MANIFEST_EMPTY');
  const forbidden = selected.find(step => FORBIDDEN_COMMANDS.has(step.command)
    || /^(payroll|payment|tax|filing|member|apikey)\./.test(step.command));
  if (forbidden) {
    throw new CommandRefusal(`${forbidden.command} is outside generic bulk approval and needs its own review`, 403, 'MANIFEST_EXCLUDED_COMMAND');
  }
  const ttl = Math.max(60, Math.min(MANIFEST_MAX_TTL_SECONDS, Math.floor(input.ttlSeconds)));
  const createdAt = input.createdAt.toISOString();
  const expiresAt = new Date(input.createdAt.getTime() + ttl * 1000).toISOString();
  let order = 0;
  const items: ManifestCandidate[] = [];
  const frozenSteps: ReviewManifest['frozenSteps'] = {};
  for (const step of selected) {
    const version = stepVersion(step as ReviewStep & { dependencies?: unknown });
    frozenSteps[step.id] = { version, command: step.command, position: step.position };
    const records = step.recordIds && step.recordIds.length > 0 ? step.recordIds : [null];
    for (const record of records) {
      const itemId = `${step.id}:${record ? `${record.collectionId}/${record.id}` : 'step'}`;
      items.push({
        itemId, workspaceId: input.workspaceId, stepId: step.id, position: step.position, order: order++,
        command: step.command, version, recordId: record, source: sourceOf(step, record, input.scope, input.sourceByStep?.[step.id]),
        amountCents: amountOf(step.preview), currency: input.currency, effects: Array.isArray(step.preview.effects) ? step.preview.effects.slice(0, 8) : [],
        preview: boundedPreview(step.preview), dependencies: ((step as ReviewStep & { dependencies?: Array<{ collectionId: string; id?: string; written?: boolean }> }).dependencies || []).map(d => ({ ...d })),
        actorUid: input.actorUid, preparer: input.preparer, reviewerUid: input.reviewerUid, clientId: input.clientId,
        ruleVersion: input.ruleVersion, policyVersion: input.policyVersion,
      });
    }
  }
  const selectionDigest = createHash('sha256').update(stable(items.map(item => ({
    itemId: item.itemId, version: item.version, order: item.order, amountCents: item.amountCents,
    currency: item.currency, source: item.source, policyVersion: item.policyVersion, ruleVersion: item.ruleVersion,
  })))).digest('hex');
  const groups = partitionGroups(items, frozenSteps, selected.map(step => step.id));
  const workspaceIds = [...new Set(items.map(item => item.workspaceId))];
  return {
    id: input.id, workspaceId: input.workspaceId, workspaceIds, crossWorkspace: workspaceIds.length > 1,
    sandboxId: input.scope.sandboxId, actorUid: input.actorUid, preparer: input.preparer,
    reviewerUid: input.reviewerUid, clientId: input.clientId, ruleVersion: input.ruleVersion,
    policyVersion: input.policyVersion, createdAt, expiresAt, selectionDigest, items, frozenSteps, groups,
    receipts: [], groupStates: Object.fromEntries(groups.map(group => [group.groupId, 'pending' as const])),
  };
}

/**
 * Split by workspace, dependency and shared writes. Arms in the same connected component stay in
 * one group; a component larger than the acceptance batch is split into ordered chunks, and later
 * chunks carry blockedBy so an earlier chunk's result must exist before they can start.
 */
export function partitionGroups(items: ManifestCandidate[], frozenSteps: ReviewManifest['frozenSteps'], stepsInOrder: string[]): ManifestGroup[] {
  const byWorkspace = new Map<string, ManifestCandidate[]>();
  for (const item of items) byWorkspace.set(item.workspaceId, [...(byWorkspace.get(item.workspaceId) || []), item]);
  const groups: ManifestGroup[] = [];
  for (const [workspaceId, wsItems] of [...byWorkspace.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const stepIds = [...new Set(wsItems.map(item => item.stepId))].sort((a, b) => (frozenSteps[a]?.position ?? 0) - (frozenSteps[b]?.position ?? 0));
    const parent = new Map(stepIds.map(id => [id, id]));
    const find = (id: string): string => { let current = id; while (parent.get(current) !== current) current = parent.get(current)!; return current; };
    const join = (a: string, b: string) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent.set(rb, ra); };
    const writes = new Map<string, string[]>();
    for (const stepId of stepIds) {
      for (const item of wsItems.filter(item => item.stepId === stepId)) {
        for (const record of item.recordId ? [item.recordId] : []) {
          const key = `${record.collectionId}:${record.id}`;
          writes.set(key, [...(writes.get(key) || []), stepId]);
        }
        for (const dep of item.dependencies) {
          if (!dep.written || !dep.id) continue;
          const key = `${dep.collectionId}:${dep.id}`;
          writes.set(key, [...(writes.get(key) || []), stepId]);
        }
      }
      for (const item of wsItems.filter(item => item.stepId === stepId)) {
        for (const dep of item.dependencies) {
          if (!dep.id) continue;
          for (const [key, owners] of writes) {
            if (key === `${dep.collectionId}:${dep.id}` || key.endsWith(`:${dep.id}`)) owners.forEach(owner => join(stepId, owner));
          }
        }
      }
    }
    for (const owners of writes.values()) owners.slice(1).forEach(owner => join(owners[0], owner));
    const components = new Map<string, string[]>();
    for (const stepId of stepIds) components.set(find(stepId), [...(components.get(find(stepId)) || []), stepId]);
    const ordered = [...components.values()].map(steps => steps.sort((a, b) => (frozenSteps[a]?.position ?? 0) - (frozenSteps[b]?.position ?? 0)))
      .sort((a, b) => (frozenSteps[a[0]]?.position ?? 0) - (frozenSteps[b[0]]?.position ?? 0));
    const wsGroups: ManifestGroup[] = [];
    const addGroup = (chunk: string[], extraBlocked: string[] = []) => {
      const groupId = `${workspaceId}:g${wsGroups.length + 1}`;
      const prior = wsGroups.filter(group => group.stepIds.some(stepId => chunk.some(next =>
        wsItems.some(item => item.stepId === next && item.dependencies.some(dep => dep.id && dep.written
          && wsItems.some(other => other.stepId === stepId && other.recordId && other.recordId.id === dep.id))))))
        .map(group => group.groupId);
      wsGroups.push({
        groupId, workspaceId, stepIds: chunk,
        itemIds: wsItems.filter(item => chunk.includes(item.stepId)).sort((a, b) => a.order - b.order).map(item => item.itemId),
        blockedBy: [...new Set([...extraBlocked, ...prior])],
      });
    };
    let pack: string[] = [];
    for (const component of ordered) {
      if (component.length > MANIFEST_GROUP_MAX_STEPS) {
        if (pack.length) { addGroup(pack); pack = []; }
        for (let start = 0; start < component.length; start += MANIFEST_GROUP_MAX_STEPS) {
          const chunk = component.slice(start, start + MANIFEST_GROUP_MAX_STEPS);
          addGroup(chunk, wsGroups.length > 0 && start > 0 ? [wsGroups[wsGroups.length - 1].groupId] : []);
        }
        continue;
      }
      if (pack.length + component.length > MANIFEST_GROUP_MAX_STEPS) { addGroup(pack); pack = []; }
      pack.push(...component);
    }
    if (pack.length) addGroup(pack);
    // Every group gets a unique ID even when a single component is split across chunks.
    if (wsItems.some(item => !stepIds.includes(item.stepId))) throw new CommandRefusal('A frozen item refers to a missing step', 409, 'MANIFEST_BROKEN');
    groups.push(...wsGroups);
  }
  // stepsInOrder is the frozen order; groups preserve that order through sort above. Keep parameter used for callers.
  void stepsInOrder;
  return groups;
}

/** True once the frozen selection's expiry has passed; an expired manifest never applies. */
export function manifestIsExpired(manifest: Pick<ReviewManifest, 'expiresAt'>, now = new Date()): boolean {
  return new Date(manifest.expiresAt).getTime() <= now.getTime();
}

/** Compare the frozen versions with live sandbox steps. A changed step pauses all its frozen items. */
export function revalidateManifest(manifest: Pick<ReviewManifest, 'frozenSteps' | 'items'>, liveSteps: ReviewStep[], _now = new Date()) {
  const live = new Map(liveSteps.map(step => [step.id, step]));
  const changedSteps = new Set<string>();
  const changed: ManifestChange[] = [];
  for (const [stepId, frozen] of Object.entries(manifest.frozenSteps)) {
    const step = live.get(stepId);
    const liveVersion = step ? stepVersion(step as ReviewStep & { dependencies?: unknown }) : null;
    if (liveVersion === frozen.version) continue;
    changedSteps.add(stepId);
    const items = manifest.items.filter(item => item.stepId === stepId);
    for (const item of items) {
      const change: ManifestChange = {
        itemId: item.itemId, stepId, kind: liveVersion === null ? 'removed' : 'changed',
        frozenVersion: frozen.version, liveVersion, command: frozen.command, position: frozen.position,
      };
      changed.push(change);
    }
  }
  const unchangedStepIds = Object.keys(manifest.frozenSteps).filter(stepId => !changedSteps.has(stepId));
  return { changed, changedStepIds: [...changedSteps], unchangedStepIds, stale: changed.length > 0 };
}

function frozenSummary(manifest: ReviewManifest, group: ManifestGroup) {
  const groupItems = manifest.items.filter(item => item.stepId && group.stepIds.includes(item.stepId)).sort((a, b) => a.order - b.order);
  return {
    digest: manifest.selectionDigest, itemCount: groupItems.length, stepCount: group.stepIds.length,
    itemIds: groupItems.map(item => item.itemId), stepIds: [...group.stepIds],
    amountCents: groupItems.reduce((sum, item) => sum + item.amountCents, 0),
    currency: groupItems[0]?.currency || '', order: groupItems.map(item => item.itemId),
  };
}

function makeReceipt(manifest: ReviewManifest, group: ManifestGroup, now: Date, input: {
  status: ManifestReceipt['status']; reason: string | null; decidedBy: string | null;
  changes?: ManifestChange[]; acceptedSteps?: string[]; sandboxReceipt?: ReviewReceipt | null; note?: string;
}): ManifestReceipt {
  const frozen = frozenSummary(manifest, group);
  const sandboxReceipt = input.sandboxReceipt || null;
  const acceptedSteps = input.acceptedSteps || sandboxReceipt?.accepted || [];
  return {
    manifestId: manifest.id, groupId: group.groupId, workspaceId: group.workspaceId, status: input.status,
    reason: input.reason, decidedBy: input.decidedBy, decidedAt: now.toISOString(), frozen,
    changedSinceFreeze: input.changes || [], acceptedSteps, skipped: sandboxReceipt?.skipped || [],
    amounts: sandboxReceipt?.amounts || [], outcomes: sandboxReceipt?.outcomes || [],
    delivery: sandboxReceipt?.delivery || 'none', sandboxReceipt,
    note: input.note || (input.status === 'accepted'
      ? (input.changes?.length ? 'Accepted only frozen items that still match. Changed items stayed out of this approval.' : 'Accepted exactly the frozen selection.')
      : input.status === 'paused' ? 'Nothing was applied. Freeze a new selection or resolve the reason before trying again.'
        : 'The commit result is uncertain. Check the sandbox and this manifest before retrying; do not submit the selection again.'),
  };
}

function manifestCollection(db: Firestore) {
  return db.collection('reviewManifests');
}

export async function loadReviewManifest(db: Firestore, id: string): Promise<ReviewManifest | null> {
  const snap = await manifestCollection(db).doc(id).get();
  return snap.exists ? (snap.data() as ReviewManifest) : null;
}

async function saveReviewManifest(db: Firestore, manifest: ReviewManifest): Promise<void> {
  await manifestCollection(db).doc(manifest.id).set(manifest, { merge: false });
}

/** Freeze the selected sandbox steps after authenticating through the same person check as review. */
export async function freezeReviewManifest(req: Request, input: FreezeManifestInput, db: Firestore = getDb()): Promise<ReviewManifest> {
  const scope: ManifestScope = { workspaceId: String((req as Request & { params?: { workspaceId?: string } }).params?.workspaceId || ''), sandboxId: input.sandboxId };
  const review = await reviewSandbox(req, { workspaceId: req.body?.workspaceId || req.query?.workspaceId as string || scope.workspaceId, sandboxId: input.sandboxId }, { kind: 'review' }, db);
  const user = requestUser(req);
  if (user.developerWorkspaceId) throw new CommandRefusal('API keys cannot freeze review selections', 403, 'PERSON_REQUIRED');
  const actorUid = user.uid || '';
  const workspaceId = String((req.body?.workspaceId || req.query?.workspaceId || (review as { workspaceId?: string }).workspaceId || ''));
  if (!workspaceId) throw new CommandRefusal('Expected a workspace', 400, 'WORKSPACE_REQUIRED');
  const selected = input.stepIds && input.stepIds.length > 0 ? input.stepIds : (review.plan?.readyStepIds || review.steps.filter(step => step.state === 'pending').map(step => step.id));
  const now = input.now || new Date();
  const manifest = createFrozenManifest({
    id: `rm_${createHash('sha256').update(`${workspaceId}:${input.sandboxId}:${review.revision}:${selected.join(',')}:${now.toISOString()}`).digest('hex').slice(0, 24)}`,
    workspaceId, workspaceIds: [workspaceId], scope, steps: review.steps, selectedStepIds: selected,
    actorUid, preparer: input.preparer || review.context?.submittedBy || actorUid, reviewerUid: input.reviewerUid ?? null,
    clientId: input.clientId ?? null, currency: review.context?.currency || '', ruleVersion: input.ruleVersion || 'sandbox-review-v1',
    policyVersion: input.policyVersion || 'bulk-policy-v1', sourceByStep: input.sourceByStep,
    createdAt: now, ttlSeconds: input.ttlSeconds ?? MANIFEST_DEFAULT_TTL_SECONDS,
    crossWorkspaceApproved: input.crossWorkspaceApproved === true,
  });
  if (manifest.crossWorkspace && !input.crossWorkspaceApproved) {
    throw new CommandRefusal('Cross-workspace groups need separate approval first', 403, 'CROSS_WORKSPACE_APPROVAL_REQUIRED');
  }
  await saveReviewManifest(db, manifest);
  return manifest;
}

/**
 * Approve one frozen group. The live steps are re-read through `reviewSandbox`, then the same
 * `reviewSandbox` accept intent commits only the unchanged frozen step IDs. Changed items never
 * enter the acceptance list. Expired manifests pause without calling accept.
 */
export async function approveManifestGroup(req: Request, input: {
  manifestId: string; groupId: string; confirmRechecked?: string[]; confirmHighRisk?: string;
  confirmCrossWorkspace?: boolean; now?: Date;
}, db: Firestore = getDb()): Promise<ManifestReceipt> {
  const now = input.now || new Date();
  const manifest = await loadReviewManifest(db, input.manifestId);
  if (!manifest) throw new CommandRefusal('Review manifest not found', 404, 'MANIFEST_NOT_FOUND');
  const group = manifest.groups.find(row => row.groupId === input.groupId);
  if (!group) throw new CommandRefusal('That frozen group does not exist', 404, 'MANIFEST_GROUP_NOT_FOUND');
  if (manifest.crossWorkspace && input.confirmCrossWorkspace !== true) {
    throw new CommandRefusal('This cross-workspace manifest needs each group approved separately with explicit cross-workspace confirmation', 403, 'CROSS_WORKSPACE_APPROVAL_REQUIRED');
  }
  const existing = manifest.receipts.find(receipt => receipt.groupId === group.groupId && receipt.status === 'accepted');
  if (existing) return existing; // idempotent: do not apply a committed group twice
  const user = requestUser(req);
  if (user.developerWorkspaceId) throw new CommandRefusal('API keys cannot approve review manifests', 403, 'PERSON_REQUIRED');
  const uid = user.uid || '';
  if (manifest.reviewerUid && manifest.reviewerUid !== uid) {
    throw new CommandRefusal('Only the named reviewer can approve this manifest', 403, 'REVIEWER_REQUIRED');
  }
  const record = async (receipt: ManifestReceipt) => {
    manifest.receipts = [...manifest.receipts.filter(row => row.groupId !== receipt.groupId), receipt];
    // A group that applied only its unchanged items still pauses anything blocked on it,
    // so a later group cannot build on a changed or missing dependency.
    manifest.groupStates[group.groupId] = receipt.status === 'accepted' && receipt.changedSinceFreeze.length > 0 ? 'paused' : receipt.status;
    if (!manifest.reviewerUid && receipt.decidedBy) manifest.reviewerUid = receipt.decidedBy;
    await saveReviewManifest(db, manifest);
    return receipt;
  };
  const paused = (reason: string, changes: ManifestChange[] = [], note?: string) => record(makeReceipt(manifest, group, now, {
    status: 'paused', reason, decidedBy: uid, changes, note,
  }));
  if (manifestIsExpired(manifest, now)) return paused('expired', [], 'The frozen selection expired. Nothing was applied; freeze a new selection.');
  if (group.workspaceId !== manifest.workspaceId && !manifest.crossWorkspace) return paused('workspace-mismatch');
  for (const blocker of group.blockedBy) {
    if (manifest.groupStates[blocker] !== 'accepted') return paused('dependency-pending', [], `Wait for the earlier group ${blocker} to finish before this group is approved.`);
  }
  // Authenticate and read the live sandbox with the same implementation the review screen uses.
  const review = await reviewSandbox(req, { workspaceId: group.workspaceId, sandboxId: manifest.sandboxId }, { kind: 'review' }, db);
  const live = revalidateManifest(manifest, review.steps, now);
  if (live.changed.length > 0) {
    // Only unchanged steps are eligible; changed items stay out of the approval. If every group step changed, pause.
    const acceptable = group.stepIds.filter(stepId => live.unchangedStepIds.includes(stepId));
    if (acceptable.length === 0) {
      return paused('items-changed', live.changed, 'Every item in this group changed or disappeared since the freeze. Nothing was applied; freeze a new selection.');
    }
    const intent: SandboxReviewIntent = {
      kind: 'accept', stepIds: acceptable, revision: review.revision,
      ...(input.confirmRechecked ? { confirmRechecked: input.confirmRechecked } : {}),
      ...(input.confirmHighRisk ? { confirmHighRisk: input.confirmHighRisk } : {}),
    } as SandboxReviewIntent;
    try {
      const done = await reviewSandbox(req, { workspaceId: group.workspaceId, sandboxId: manifest.sandboxId }, intent, db);
      const receipt = makeReceipt(manifest, group, new Date(), {
        status: done.receipt?.accepted.length ? 'accepted' : 'paused', reason: done.receipt?.accepted.length ? 'items-changed' : 'not-accepted',
        decidedBy: uid, changes: live.changed, acceptedSteps: done.receipt?.accepted || [], sandboxReceipt: done.receipt || null,
        note: 'Accepted only frozen items that still match. Changed items were excluded and remain in the sandbox for a new review.',
      });
      return record(receipt);
    } catch (error) {
      return record(makeReceipt(manifest, group, new Date(), {
        status: 'uncertain', reason: error instanceof Error ? error.message : 'unknown', decidedBy: uid,
        changes: live.changed, acceptedSteps: acceptable,
      }));
    }
  }
  const intent: SandboxReviewIntent = {
    kind: 'accept', stepIds: group.stepIds, revision: review.revision,
    ...(input.confirmRechecked ? { confirmRechecked: input.confirmRechecked } : {}),
    ...(input.confirmHighRisk ? { confirmHighRisk: input.confirmHighRisk } : {}),
  } as SandboxReviewIntent;
  try {
    const done = await reviewSandbox(req, { workspaceId: group.workspaceId, sandboxId: manifest.sandboxId }, intent, db);
    const receipt = makeReceipt(manifest, group, new Date(), {
      status: done.receipt?.accepted.length ? 'accepted' : 'paused',
      reason: done.receipt?.accepted.length ? null : (done.skipped[0] || 'not-accepted'),
      decidedBy: uid, changes: [], acceptedSteps: done.receipt?.accepted || [], sandboxReceipt: done.receipt || null,
      ...(done.skipped.length ? { note: 'Some frozen steps were not accepted by the shared review gate; the receipt lists them.' } : {}),
    });
    return record(receipt);
  } catch (error) {
    // A worker may have stopped after the books accepted the group but before this receipt was stored.
    // The result is uncertain: never blindly submit again; the caller checks the sandbox and manifest.
    return record(makeReceipt(manifest, group, new Date(), {
      status: 'uncertain', reason: error instanceof Error ? error.message : 'unknown', decidedBy: uid,
      acceptedSteps: group.stepIds,
    }));
  }
}

/** Expire open manifests without touching any books; used by scheduled cleanup or tests. */
export async function expiredManifestIds(db: Firestore, now = new Date()): Promise<string[]> {
  const snap = await manifestCollection(db).get();
  return snap.docs.filter(doc => {
    const manifest = doc.data() as ReviewManifest;
    return new Date(manifest.expiresAt).getTime() <= now.getTime()
      && Object.values(manifest.groupStates || {}).some(state => state === 'pending');
  }).map(doc => doc.id);
}

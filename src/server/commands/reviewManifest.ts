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
import { canonicalJson, sha256Hex } from '../../lib/auditHashChain';
import type { Request } from 'express';
import { getDb, type Firestore } from '../db/firestore';
import { CommandRefusal as CR } from '../utils/commandExecutor';
import { rolloutOffMessage, rolloutOn } from '../../areas/platform/domain/rolloutControls';
import { requestUser } from '../auth/requestUser';
import { reviewSandbox, type SandboxReviewIntent } from './sandboxReview';
import { parentsOf } from './sandboxRebuild';
import { summarizeAmounts } from './sandboxReviewPlan';
import { commandRegistry } from './defaultRegistry';
import { stepRisk } from './sandboxStepCommands';
import type { ReviewReceipt, ReviewStep, StepPreview } from '../../lib/sandboxReviewContract';

export const MANIFEST_GROUP_MAX_STEPS = 50; // same bound as the section B acceptance batch
export const MANIFEST_DEFAULT_TTL_SECONDS = 15 * 60;
export const MANIFEST_MAX_TTL_SECONDS = 24 * 60 * 60;
/** Money movement, payroll, filing and access commands stay outside generic bulk approval. */
export function isBulkExcludedCommand(name: string): boolean {
  if (!commandRegistry.get(name)) return true; // unknown commands fail closed
  const excluded = new Set([
    'invoice.email', // a person reads the whole text first
    'loan.payment', 'payment.apply', 'payment.creditapply', 'payment.creditrefund', 'payment.creditsautoapply', 'payment.deposit',
    'payment.receive', 'payment.void', 'reconciliations.banklinepay', 'reconciliations.banklinedeposit', 'tax.file', 'groups.share', 'groups.unshare',
    'invite.accept', 'workspace.addmember', 'workspace.invite', 'workspace.removemember', 'workspace.revokeinvite',
    'workspace.updaterole', 'user.aikeyset', 'user.aikeyremove', 'apikey.provision', 'apikey.rename', 'apikey.revoke', 'apikey.revokepersonal',
  ]);
  return excluded.has(name) || /^payroll\./.test(name) || /^apikey\./.test(name);
}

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
  workspaceId?: string;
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


export function stepVersion(s: Pick<ReviewStep, 'command' | 'input' | 'position' | 'preview' | 'recordIds' | 'inverse'> & { dependencies?: unknown }): string {
  // Overlay state on a dependency row (baseVersion/fromOverlay) changes after another group is
  // accepted; only the record identity and write/read role are part of this candidate's version.
  // The shared review's own recheck confirms the underlying live values before applying.
  const dependencies = Array.isArray(s.dependencies) ? s.dependencies.map(dep => {
    const row = dep && typeof dep === 'object' ? dep as Record<string, unknown> : {};
    return { collectionId: row.collectionId, id: row.id, written: row.written };
  }) : [];
  return sha256Hex(canonicalJson({
    command: s.command, input: s.input, position: s.position, preview: s.preview,
    recordIds: s.recordIds || [], inverse: s.inverse || null, dependencies,
  }));
}

function bp(preview: StepPreview): BoundedPreview {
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

function ao(s: ReviewStep, currency: string): number {
  // The command-aware money owner in sandboxReviewPlan: one side only, and document amounts for drafts.
  const [summary] = summarizeAmounts([s as never], currency);
  return summary?.acceptedCents ?? 0;
}

function so(s: ReviewStep, record: ManifestCandidate['recordId'], scope: ManifestScope, given?: ManifestSource): ManifestSource {
  if (given) return given;
  if (record) return { kind: 'record', id: record.id, collectionId: record.collectionId, stepId: s.id };
  return { kind: 'step', id: s.id, stepId: s.id, collectionId: `sandbox:${scope.sandboxId}` };
}

type DepStep = ReviewStep & { dependencies?: Array<{ collectionId: string; id?: string; written?: boolean }> };
/** The same prerequisite closure the shared acceptance planner adds, over the given steps. */
function pc(stepIds: Iterable<string>, steps: readonly ReviewStep[]): Set<string> {
  const all = steps.map(s => ({
    ...s, dependencies: Array.isArray((s as DepStep).dependencies) ? (s as DepStep).dependencies : [],
  })) as unknown as DepStep[];
  const ids = new Set(all.map(s => s.id));
  const closure = new Set<string>();
  for (const id of stepIds) {
    if (!ids.has(id)) continue;
    const local = new Set([id]);
    for (const s of [...all].reverse()) {
      if (local.has(s.id)) for (const parent of parentsOf(s as never, all as never)) local.add(parent);
    }
    local.forEach(member => closure.add(member));
  }
  return closure;
}

/** Pure freeze: deterministic items, digest, expiry and grouping. No database or request. */
export function createFrozenManifest(ip: {
  id: string; workspaceId: string; workspaceIds: string[]; scope: ManifestScope; steps: ReviewStep[];
  selectedStepIds: string[]; actorUid: string; preparer: string; reviewerUid: string | null; clientId: string | null;
  currency: string; ruleVersion: string; policyVersion: string; sourceByStep?: Record<string, ManifestSource>;
  createdAt: Date; ttlSeconds: number; crossWorkspaceApproved: boolean;
}): ReviewManifest {
  // Freeze the complete prerequisite set, so acceptance can never pull in an unfrozen step.
  const selectedSet = pc(ip.selectedStepIds, ip.steps);
  const selected = ip.steps.filter(s => selectedSet.has(s.id)).sort((a, b) => a.position - b.position);
  if (selected.length === 0) throw new CR('Choose an item', 400, 'MANIFEST_EMPTY');
  const forbidden = selected.find(s => isBulkExcludedCommand(s.command));
  if (forbidden) {
    throw new CR(`${forbidden.command} is outside generic bulk approval`, 403, 'MANIFEST_EXCLUDED_COMMAND');
  }
  const highRisk = selected.find(s => stepRisk(s.command) === 'high');
  if (highRisk) {
    throw new CR(`${highRisk.command} is high-risk; review it on its own`, 409, 'MANIFEST_HIGH_RISK_ALONE');
  }
  const ttl = Math.max(60, Math.min(MANIFEST_MAX_TTL_SECONDS, Math.floor(ip.ttlSeconds)));
  const createdAt = ip.createdAt.toISOString();
  const expiresAt = new Date(ip.createdAt.getTime() + ttl * 1000).toISOString();
  let order = 0;
  const items: ManifestCandidate[] = [];
  const frozenSteps: ReviewManifest['frozenSteps'] = {};
  for (const s of selected) {
    const version = stepVersion(s as ReviewStep & { dependencies?: unknown });
    frozenSteps[s.id] = { version, command: s.command, position: s.position };
    const records = s.recordIds && s.recordIds.length > 0 ? s.recordIds : [null];
    for (const record of records) {
      const itemId = `${s.id}:${record ? `${record.collectionId}/${record.id}` : 'step'}`;
      items.push({
        itemId, workspaceId: ip.workspaceId, stepId: s.id, position: s.position, order: order++,
        command: s.command, version, recordId: record, source: so(s, record, ip.scope, ip.sourceByStep?.[s.id]),
        amountCents: ao(s, ip.currency), currency: ip.currency, effects: Array.isArray(s.preview.effects) ? s.preview.effects.slice(0, 8) : [],
        preview: bp(s.preview), dependencies: ((s as ReviewStep & { dependencies?: Array<{ collectionId: string; id?: string; written?: boolean }> }).dependencies || []).map(d => ({ ...d })),
        actorUid: ip.actorUid, preparer: ip.preparer, reviewerUid: ip.reviewerUid, clientId: ip.clientId,
        ruleVersion: ip.ruleVersion, policyVersion: ip.policyVersion,
      });
    }
  }
  const selectionDigest = sha256Hex(canonicalJson(items.map(it => ({
    itemId: it.itemId, version: it.version, order: it.order, amountCents: it.amountCents,
    currency: it.currency, source: it.source, policyVersion: it.policyVersion, ruleVersion: it.ruleVersion,
  }))));
  const groups = partitionGroups(items, frozenSteps, selected.map(s => s.id));
  // One workspace per manifest today. Cross-workspace groups need a separate owner-approved
  // flow; no caller can put two workspaces in one frozen selection, so crossWorkspace stays false.
  const workspaceIds = [...new Set(items.map(it => it.workspaceId))];
  return {
    id: ip.id, workspaceId: ip.workspaceId, workspaceIds, crossWorkspace: workspaceIds.length > 1,
    sandboxId: ip.scope.sandboxId, actorUid: ip.actorUid, preparer: ip.preparer,
    reviewerUid: ip.reviewerUid, clientId: ip.clientId, ruleVersion: ip.ruleVersion,
    policyVersion: ip.policyVersion, createdAt, expiresAt, selectionDigest, items, frozenSteps, groups,
    receipts: [], groupStates: Object.fromEntries(groups.map(g => [g.groupId, 'pending' as const])),
  };
}

/**
 * Split by workspace, dependency and shared writes. Arms in the same connected component stay in
 * one group; a component larger than the acceptance batch is split into ordered chunks, and later
 * chunks carry blockedBy so an earlier chunk's result must exist before they can start.
 */
export function partitionGroups(items: ManifestCandidate[], frozenSteps: ReviewManifest['frozenSteps'], stepsInOrder: string[]): ManifestGroup[] {
  const byWorkspace = new Map<string, ManifestCandidate[]>();
  for (const it of items) byWorkspace.set(it.workspaceId, [...(byWorkspace.get(it.workspaceId) || []), it]);
  const groups: ManifestGroup[] = [];
  for (const [workspaceId, wsItems] of [...byWorkspace.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const stepIds = [...new Set(wsItems.map(it => it.stepId))].sort((a, b) => (frozenSteps[a]?.position ?? 0) - (frozenSteps[b]?.position ?? 0));
    const parent = new Map(stepIds.map(id => [id, id]));
    const find = (id: string): string => { let current = id; while (parent.get(current) !== current) current = parent.get(current)!; return current; };
    const join = (a: string, b: string) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent.set(rb, ra); };
    const writes = new Map<string, string[]>();
    for (const stepId of stepIds) {
      for (const it of wsItems.filter(it => it.stepId === stepId)) {
        for (const record of it.recordId ? [it.recordId] : []) {
          const key = `${record.collectionId}:${record.id}`;
          writes.set(key, [...(writes.get(key) || []), stepId]);
        }
        for (const dep of it.dependencies) {
          if (!dep.written || !dep.id) continue;
          const key = `${dep.collectionId}:${dep.id}`;
          writes.set(key, [...(writes.get(key) || []), stepId]);
        }
      }
      for (const it of wsItems.filter(it => it.stepId === stepId)) {
        for (const dep of it.dependencies) {
          if (!dep.id) continue;
          writes.get(`${dep.collectionId}:${dep.id}`)?.forEach(owner => join(stepId, owner));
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
      const prior = wsGroups.filter(g => g.stepIds.some(stepId => chunk.some(next =>
        wsItems.some(it => it.stepId === next && it.dependencies.some(dep => dep.id && dep.written
          && wsItems.some(other => other.stepId === stepId && other.recordId && other.recordId.id === dep.id))))))
        .map(g => g.groupId);
      wsGroups.push({
        groupId, workspaceId, stepIds: chunk,
        itemIds: wsItems.filter(it => chunk.includes(it.stepId)).sort((a, b) => a.order - b.order).map(it => it.itemId),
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
    if (wsItems.some(it => !stepIds.includes(it.stepId))) throw new CR('Missing frozen step', 409, 'MANIFEST_BROKEN');
    groups.push(...wsGroups);
  }
  // stepsInOrder is the frozen order; groups preserve that order through sort above. Keep parameter used for callers.
  void stepsInOrder;
  return groups;
}

/** True once the frozen selection's expiry has passed; an expired manifest never applies. */
export function manifestIsExpired(m: Pick<ReviewManifest, 'expiresAt'>, now = new Date()): boolean {
  return new Date(m.expiresAt).getTime() <= now.getTime();
}

/** Compare the frozen versions with live sandbox steps. A changed step pauses all its frozen items. */
export function revalidateManifest(m: Pick<ReviewManifest, 'frozenSteps' | 'items'>, liveSteps: ReviewStep[], _now = new Date(), onlyStepIds?: readonly string[]) {
  const live = new Map(liveSteps.map(s => [s.id, s]));
  const scope = onlyStepIds ? [...new Set(onlyStepIds)] : Object.keys(m.frozenSteps);
  const changedSteps = new Set<string>();
  const changed: ManifestChange[] = [];
  for (const stepId of scope) {
    const frozen = m.frozenSteps[stepId];
    if (!frozen) continue;
    const s = live.get(stepId);
    const liveVersion = s ? stepVersion(s as ReviewStep & { dependencies?: unknown }) : null;
    if (liveVersion === frozen.version) continue;
    changedSteps.add(stepId);
    const items = m.items.filter(it => it.stepId === stepId);
    for (const it of items) {
      changed.push({
        itemId: it.itemId, stepId, kind: liveVersion === null ? 'removed' : 'changed',
        frozenVersion: frozen.version, liveVersion, command: frozen.command, position: frozen.position,
      });
    }
  }
  const unchangedStepIds = scope.filter(stepId => !changedSteps.has(stepId));
  return { changed, changedStepIds: [...changedSteps], unchangedStepIds, stale: changed.length > 0 };
}

export function frozenSummary(m: ReviewManifest, g: ManifestGroup) {
  const groupItems = m.items.filter(it => it.stepId && g.stepIds.includes(it.stepId)).sort((a, b) => a.order - b.order);
  const seenSteps = new Set<string>();
  const stepTotal = groupItems.reduce((sum, it) => {
    if (seenSteps.has(it.stepId)) return sum;
    seenSteps.add(it.stepId);
    return sum + it.amountCents;
  }, 0);
  return {
    digest: m.selectionDigest, itemCount: groupItems.length, stepCount: g.stepIds.length,
    itemIds: groupItems.map(it => it.itemId), stepIds: [...g.stepIds],
    amountCents: stepTotal, currency: groupItems[0]?.currency || '', order: groupItems.map(it => it.itemId),
  };
}

function mr(m: ReviewManifest, g: ManifestGroup, now: Date, ip: {
  status: ManifestReceipt['status']; reason: string | null; decidedBy: string | null;
  changes?: ManifestChange[]; acceptedSteps?: string[]; sandboxReceipt?: ReviewReceipt | null; note?: string;
}): ManifestReceipt {
  const frozen = frozenSummary(m, g);
  const sandboxReceipt = ip.sandboxReceipt || null;
  const acceptedSteps = ip.acceptedSteps || sandboxReceipt?.accepted || [];
  const nothing = acceptedSteps.length > 0 ? 'Nothing more was applied' : 'Nothing was applied';
  return {
    manifestId: m.id, groupId: g.groupId, workspaceId: g.workspaceId, status: ip.status,
    reason: ip.reason, decidedBy: ip.decidedBy, decidedAt: now.toISOString(), frozen,
    changedSinceFreeze: ip.changes || [], acceptedSteps, skipped: sandboxReceipt?.skipped || [],
    amounts: sandboxReceipt?.amounts || [], outcomes: sandboxReceipt?.outcomes || [],
    delivery: sandboxReceipt?.delivery || 'none', sandboxReceipt,
    note: ip.note || (ip.status === 'accepted'
      ? (ip.changes?.length ? 'Accepted unchanged frozen items only.' : 'Accepted the frozen selection.')
      : ip.status === 'paused' ? `${nothing}. Freeze a new selection or resolve the reason.`
        : 'Commit result uncertain. Check the sandbox before retrying.'),
  };
}

function mc(db: Firestore) {
  return db.collection('reviewManifests');
}

export async function loadReviewManifest(db: Firestore, id: string): Promise<ReviewManifest | null> {
  const snap = await mc(db).doc(id).get();
  return snap.exists ? (snap.data() as ReviewManifest) : null;
}

export async function listReviewManifests(db: Firestore, workspaceId: string, sandboxId: string): Promise<ReviewManifest[]> {
  const snap = await mc(db).where('workspaceId', '==', workspaceId).where('sandboxId', '==', sandboxId).limit(20).get();
  return snap.docs.map(doc => doc.data() as ReviewManifest).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function saveM(db: Firestore, m: ReviewManifest): Promise<void> {
  await mc(db).doc(m.id).set(m, { merge: false });
}

/** Freeze the selected sandbox steps after authenticating through the same person check as review. */
export async function freezeReviewManifest(req: Request, ip: FreezeManifestInput, db: Firestore = getDb()): Promise<ReviewManifest> {
  const wsId = ip.workspaceId || req.body?.workspaceId || req.query?.workspaceId as string || '';
  const rv = await reviewSandbox(req, { workspaceId: wsId, sandboxId: ip.sandboxId }, { kind: 'review' }, db);
  const user = requestUser(req);
  if (user.developerWorkspaceId || user.usedApiKeyId) throw new CR('API keys cannot freeze selections', 403, 'PERSON_REQUIRED');
  const actorUid = user.uid || '';
  const workspaceId = String(wsId || (rv as { workspaceId?: string }).workspaceId || '');
  if (!workspaceId) throw new CR('Expected a workspace', 400, 'WORKSPACE_REQUIRED');
  const selected = ip.stepIds && ip.stepIds.length > 0 ? ip.stepIds : (rv.plan?.readyStepIds || rv.steps.filter(s => s.state === 'pending').map(s => s.id));
  const now = ip.now || new Date();
  const freezeWorkspace = (await db.collection('workspaces').doc(workspaceId).get()).data();
  if (!rolloutOn(freezeWorkspace, 'bulkApproval')) throw new CR(rolloutOffMessage('bulkApproval'), 409, 'BULK_APPROVAL_OFF');
  const m = createFrozenManifest({
    id: `rm_${sha256Hex(`${workspaceId}:${ip.sandboxId}:${rv.revision}:${selected.join(',')}:${now.toISOString()}`).slice(0, 24)}`,
    workspaceId, workspaceIds: [workspaceId], scope: { workspaceId: wsId, sandboxId: ip.sandboxId }, steps: rv.steps, selectedStepIds: selected,
    actorUid, preparer: ip.preparer || rv.context?.submittedBy || actorUid, reviewerUid: ip.reviewerUid ?? null,
    clientId: ip.clientId ?? null, currency: rv.context?.currency || '', ruleVersion: ip.ruleVersion || 'sandbox-review-v1',
    policyVersion: ip.policyVersion || 'bulk-policy-v1', sourceByStep: ip.sourceByStep,
    createdAt: now, ttlSeconds: ip.ttlSeconds ?? MANIFEST_DEFAULT_TTL_SECONDS,
    crossWorkspaceApproved: ip.crossWorkspaceApproved === true,
  });
  if (m.crossWorkspace && !ip.crossWorkspaceApproved) {
    throw new CR('Cross-workspace groups need separate approval', 403, 'CROSS_WORKSPACE_APPROVAL_REQUIRED');
  }
  await saveM(db, m);
  return m;
}

/**
 * Approve one frozen group. The live steps are re-read through `reviewSandbox`, then the same
 * `reviewSandbox` accept intent commits only the unchanged frozen step IDs. Changed items never
 * enter the acceptance list. Expired manifests pause without calling accept.
 */
export async function approveManifestGroup(req: Request, ip: {
  manifestId: string; groupId: string; confirmRechecked?: string[]; confirmHighRisk?: string;
  confirmCrossWorkspace?: boolean; now?: Date;
}, db: Firestore = getDb()): Promise<ManifestReceipt> {
  const now = ip.now || new Date();
  const m = await loadReviewManifest(db, ip.manifestId);
  if (!m) throw new CR('Review manifest not found', 404, 'MANIFEST_NOT_FOUND');
  const g = m.groups.find(row => row.groupId === ip.groupId);
  if (!g) throw new CR('That frozen group does not exist', 404, 'MANIFEST_GROUP_NOT_FOUND');
  if (m.crossWorkspace && ip.confirmCrossWorkspace !== true) {
    throw new CR('Approve this cross-workspace group separately with explicit confirmation', 403, 'CROSS_WORKSPACE_APPROVAL_REQUIRED');
  }
  // Authorize the caller and read the live sandbox before returning a cached receipt or writing anything.
  const user = requestUser(req);
  if (user.developerWorkspaceId || user.usedApiKeyId) throw new CR('API keys cannot approve manifests', 403, 'PERSON_REQUIRED');
  const uid = user.uid || '';
  if (m.reviewerUid && m.reviewerUid !== uid) {
    throw new CR('Only the named reviewer can approve', 403, 'REVIEWER_REQUIRED');
  }
  if (g.workspaceId !== m.workspaceId && !m.crossWorkspace) {
    throw new CR('Group belongs to another workspace', 403, 'GROUP_WORKSPACE_MISMATCH');
  }
  let rv: Awaited<ReturnType<typeof reviewSandbox>>;
  try {
    rv = await reviewSandbox(req, { workspaceId: g.workspaceId, sandboxId: m.sandboxId }, { kind: 'review' }, db);
  } catch (error) {
    if (error instanceof CR) throw error;
    throw new CR('No access to this workspace or sandbox', 403, 'MANIFEST_ACCESS_DENIED');
  }
  // Transactional merge: overlapping group approvals must not overwrite each other's receipts.
  // An already accepted group keeps its first full receipt; a later caller gets that receipt back.
  const persist = async (receipt: ManifestReceipt): Promise<ManifestReceipt> => {
    const stored = await db.runTransaction(async tx => {
      const ref = mc(db).doc(m.id);
      const snap = await tx.get(ref);
      if (!snap.exists) throw new CR('Review manifest not found', 404, 'MANIFEST_NOT_FOUND');
      const latest = snap.data() as ReviewManifest;
      const accepted = latest.receipts.find(row => row.groupId === g.groupId && row.status === 'accepted');
      if (accepted) return { receipt: accepted, latest };
      latest.receipts = [...latest.receipts.filter(row => row.groupId !== receipt.groupId), receipt];
      latest.groupStates[g.groupId] = receipt.status === 'accepted' && receipt.changedSinceFreeze.length > 0 ? 'paused' : receipt.status;
      if (!latest.reviewerUid && receipt.decidedBy) latest.reviewerUid = receipt.decidedBy;
      tx.set(ref, latest);
      return { receipt, latest };
    });
    m.receipts = stored.latest.receipts;
    m.groupStates = stored.latest.groupStates;
    m.reviewerUid = stored.latest.reviewerUid;
    return stored.receipt;
  };
  const paused = (reason: string, changes: ManifestChange[] = [], note?: string, acceptedSteps: string[] = []) =>
    persist(mr(m, g, now, { status: 'paused', reason, decidedBy: uid, changes, note, acceptedSteps }));
  const existing = m.receipts.find(receipt => receipt.groupId === g.groupId && receipt.status === 'accepted');
  if (existing) return existing; // idempotent: do not apply a committed group twice
  const approveWorkspace = (await db.collection('workspaces').doc(g.workspaceId).get()).data();
  if (!rolloutOn(approveWorkspace, 'bulkApproval')) throw new CR(rolloutOffMessage('bulkApproval'), 409, 'BULK_APPROVAL_OFF');
  const liveById = new Map(rv.steps.map(s => [s.id, s]));
  const prev = g.stepIds.filter(stepId => liveById.get(stepId)?.state === 'accepted');
  // A worker may have committed the sandbox steps and lost the answer before storing this receipt.
  // Recover the accepted outcome from the sandbox instead of saying nothing was applied.
  if (prev.length === g.stepIds.length && g.stepIds.length > 0) {
    return persist(mr(m, g, now, {
      status: 'accepted', reason: null, decidedBy: null, acceptedSteps: prev,
      note: 'Recovered receipt from the sandbox.',
    }));
  }
  if (manifestIsExpired(m, now)) return paused('expired', [], `The frozen selection expired. ${prev.length ? 'Nothing more' : 'Nothing'} was applied.`, prev);
  for (const blocker of g.blockedBy) {
    if (m.groupStates[blocker] !== 'accepted') return paused('dependency-pending', [], `Wait for group ${blocker} to finish.`, prev);
  }
  const activeStepIds = g.stepIds.filter(stepId => liveById.get(stepId)?.state !== 'accepted');
  const live = revalidateManifest(m, rv.steps, now, activeStepIds);
  const changedStepIds = live.changedStepIds;
  const unchanged = activeStepIds.filter(stepId => !changedStepIds.includes(stepId));
  const pendingIds = unchanged.filter(stepId => ['pending', 'needs-recheck'].includes(String(liveById.get(stepId)?.state)));
  if (pendingIds.length === 0) {
    if (changedStepIds.length === 0) return paused('not-accepted', [], 'No frozen step can apply.', prev);
    const accepted = prev;
    return persist(mr(m, g, now, {
      status: accepted.length > 0 ? 'accepted' : 'paused', reason: 'items-changed', decidedBy: uid,
      changes: live.changed, acceptedSteps: accepted,
      note: 'Changed items were excluded; review them in the sandbox.',
    }));
  }
  // planAcceptance adds unresolved prerequisites to a selected step. A frozen group must never
  // pull in a step outside its own frozen selection: refuse before any write and stay paused.
  const unresolved = rv.steps.filter(s => !['accepted', 'rejected', 'undone'].includes(String(s.state)));
  const pendingSet = new Set(pendingIds);
  const outside = [...pc(pendingIds, unresolved)].find(id => !pendingSet.has(id));
  if (outside) {
    return persist(mr(m, g, now, {
      status: 'paused', reason: 'unfrozen-prerequisite', decidedBy: uid, changes: live.changed, acceptedSteps: prev,
      note: `Step ${outside} is not in this frozen group; freeze a new selection. ${prev.length ? 'Nothing more' : 'Nothing'} was applied.`,
    }));
  }
  // A rechecked step needs the person's explicit confirmation; the accept gate refuses it otherwise.
  const confirmed = [...new Set(ip.confirmRechecked || [])].filter(id => pendingSet.has(id));
  const intent: SandboxReviewIntent = {
    kind: 'accept', stepIds: pendingIds, revision: rv.revision,
    ...(confirmed.length ? { confirmRechecked: confirmed } : {}),
    ...(ip.confirmHighRisk ? { confirmHighRisk: ip.confirmHighRisk } : {}),
  } as SandboxReviewIntent;
  try {
    const done = await reviewSandbox(req, { workspaceId: g.workspaceId, sandboxId: m.sandboxId }, intent, db);
    const accepted = [...new Set([...prev, ...(done.receipt?.accepted || [])])];
    const changed = live.changed;
    const status: ManifestReceipt['status'] = accepted.length > 0 ? 'accepted' : 'paused';
    const reason = changed.length > 0 ? 'items-changed' : (status === 'paused' ? (done.skipped[0] || 'not-accepted') : null);
    return persist(mr(m, g, new Date(), {
      status, reason, decidedBy: uid, changes: changed, acceptedSteps: accepted, sandboxReceipt: done.receipt || null,
      ...(done.skipped.length && status === 'paused' ? { note: 'The review gate skipped some frozen steps; see the receipt.' } : {}),
    }));
  } catch (error) {
    if (error instanceof CR || (error as { name?: string })?.name === 'CommandRefusal') {
      // A refusal means nothing was applied; keep uncertain only for unknown failures.
      return persist(mr(m, g, new Date(), {
        status: 'paused', reason: error instanceof Error ? error.message : 'refused', decidedBy: uid,
        changes: live.changed, acceptedSteps: prev,
      }));
    }
    return persist(mr(m, g, new Date(), {
      status: 'uncertain', reason: error instanceof Error ? error.message : 'unknown', decidedBy: uid,
      changes: live.changed, acceptedSteps: [],
    }));
  }
}

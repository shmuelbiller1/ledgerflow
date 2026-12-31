/**
 * #1470 F09: extend frozen bulk approval to explicitly named workspaces, after the single-workspace
 * proof (F01-F08). Each named workspace is authorized and frozen on its own. There is no "all
 * workspaces" form and no group-wide approval: the caller names every workspace again to approve.
 * A refusal in one company never hides data or stops the independent result for another company.
 */
import type { Request } from 'express';
import { getDb, type Firestore } from '../db/firestore';
import { CommandRefusal as CR } from '../utils/commandExecutor';
import { requestUser } from '../auth/requestUser';
import {
  approveManifestGroup, freezeReviewManifest, loadReviewManifest,
  type FreezeManifestInput, type ManifestReceipt, type ReviewManifest,
} from '../commands/reviewManifest';
import { resolveReadableGroup } from './workspaceGroupService';

export interface NamedWorkspaceSelection {
  workspaceId: string;
  sandboxId: string;
  stepIds?: string[];
}

export interface NamedWorkspaceFreezeInput extends Omit<FreezeManifestInput, 'workspaceId' | 'sandboxId' | 'stepIds'> {
  groupId?: string;
  workspaces: NamedWorkspaceSelection[];
}

export interface NamedWorkspaceFreezeOutcome {
  workspaceId: string;
  status: 'frozen' | 'refused';
  code?: string;
  message?: string;
  manifest?: ReviewManifest;
}

export interface NamedWorkspaceFreezeResult {
  groupId?: string;
  results: NamedWorkspaceFreezeOutcome[];
  frozen: number;
  refused: number;
}

export interface NamedWorkspaceDecision {
  workspaceId: string;
  manifestId: string;
  groupId: string;
  confirmRechecked?: string[];
  confirmHighRisk?: string;
}

export interface NamedWorkspaceApprovalOutcome {
  workspaceId: string;
  manifestId: string;
  groupId: string;
  status: ManifestReceipt['status'] | 'refused';
  receipt?: ManifestReceipt;
  code?: string;
  message?: string;
}

export interface NamedWorkspaceApprovalResult {
  results: NamedWorkspaceApprovalOutcome[];
  accepted: number;
  paused: number;
  uncertain: number;
  refused: number;
}

function personOnly(req: Request, action: string): string {
  const user = requestUser(req);
  if (!user?.uid || user.developerWorkspaceId || user.usedApiKeyId) {
    throw new CR(`Only a signed-in person can ${action} named workspaces`, 403, 'PERSON_REQUIRED');
  }
  return user.uid;
}

/**
 * Refusals given before the caller's access to the workspace is settled. They all read the same, so
 * they never tell an outsider what exists there. Any later refusal (another named reviewer, an item
 * outside bulk approval, two-step sign-in) is about a workspace that is open, and says so.
 */
const ACCESS_REFUSALS = new Set(['FORBIDDEN', 'ROLE_REQUIRED', 'MANIFEST_ACCESS_DENIED', 'GROUP_WORKSPACE_MISMATCH']);

function refusal(error: unknown, fallback: string): { status: number; code: string; message: string } {
  const e = error as { status?: number; code?: string; message?: string };
  const status = typeof e?.status === 'number' ? e.status : 500;
  const code = typeof e?.code === 'string' && e.code ? e.code : status === 403 ? 'FORBIDDEN' : status === 404 ? 'NOT_FOUND' : status === 400 ? 'INVALID_INPUT' : 'ERROR';
  const message = status >= 500 ? fallback : String(e?.message || fallback);
  if (status === 403 && ACCESS_REFUSALS.has(code)) return { status, code: 'NOT_OPEN', message: 'This workspace is not open to you.' };
  return { status, code, message };
}

/**
 * Freeze each named workspace separately. `groupId` is optional; when given, the caller must be
 * able to read the group and a named workspace must be a member the caller can open. Workspaces
 * are never wildcarded, and a workspace the caller cannot open is refused without its name or data.
 */
export async function freezeNamedWorkspaceManifests(
  req: Request,
  input: NamedWorkspaceFreezeInput,
  db: Firestore = getDb(),
): Promise<NamedWorkspaceFreezeResult> {
  const uid = personOnly(req, 'freeze');
  const selections = Array.isArray(input.workspaces) ? input.workspaces : [];
  if (!selections.length) throw new CR('Name at least one workspace', 400, 'WORKSPACE_REQUIRED');
  if (selections.length > 50) throw new CR('Name 50 workspaces at most', 400, 'TOO_MANY_WORKSPACES');
  const ids = selections.map(row => String(row.workspaceId || '').trim());
  if (ids.some(id => !id) || ids.some((id, index) => ids.indexOf(id) !== index)) {
    throw new CR('Name each workspace once', 400, 'INVALID_WORKSPACE');
  }
  if (selections.some(row => !String(row.sandboxId || '').trim())) {
    throw new CR('Each named workspace needs its sandbox id', 400, 'INVALID_SANDBOX');
  }
  const group = input.groupId ? await resolveReadableGroup(db, uid, input.groupId) : null;
  if (input.groupId && !group) throw new CR('Group not found', 404, 'GROUP_NOT_FOUND');

  const results: NamedWorkspaceFreezeOutcome[] = [];
  for (const selection of selections) {
    const workspaceId = String(selection.workspaceId).trim();
    if (group && !group.ids.includes(workspaceId)) {
      results.push({ workspaceId, status: 'refused', code: 'NOT_IN_GROUP', message: 'This workspace is not a member of the chosen group.' });
      continue;
    }
    if (group && !group.shown.includes(workspaceId)) {
      results.push({ workspaceId, status: 'refused', code: 'NOT_OPEN', message: 'This workspace is not open to you.' });
      continue;
    }
    try {
      const manifest = await freezeReviewManifest(req, {
        ...input,
        workspaceId,
        sandboxId: selection.sandboxId,
        ...(selection.stepIds ? { stepIds: selection.stepIds } : {}),
        // One frozen manifest belongs to one workspace; cross-workspace work is this named loop,
        // never a single manifest pretending to span books.
        crossWorkspaceApproved: false,
      }, db);
      results.push({ workspaceId, status: 'frozen', manifest });
    } catch (error) {
      const row = refusal(error, 'Could not freeze this workspace.');
      if (row.status >= 500) console.error('[named-approvals] freeze failed', workspaceId, error);
      results.push({
        workspaceId, status: 'refused',
        code: row.code,
        message: row.message,
      });
    }
  }
  return {
    ...(input.groupId ? { groupId: input.groupId } : {}),
    results,
    frozen: results.filter(row => row.status === 'frozen').length,
    refused: results.filter(row => row.status === 'refused').length,
  };
}

/**
 * Approve one frozen group in each named workspace. The caller must repeat the exact workspace
 * names in `confirmNamedWorkspaces`. Every group goes through the single-workspace
 * `approveManifestGroup` door (live authorization, named reviewer, expiry, revalidation and its own
 * receipt). A refusal is reported for that company only; the others continue independently.
 */
export async function approveNamedWorkspaceManifests(
  req: Request,
  input: { decisions: NamedWorkspaceDecision[]; confirmNamedWorkspaces: string[] },
  db: Firestore = getDb(),
): Promise<NamedWorkspaceApprovalResult> {
  personOnly(req, 'approve');
  const decisions = Array.isArray(input.decisions) ? input.decisions : [];
  if (!decisions.length) throw new CR('Choose at least one frozen group', 400, 'MANIFEST_EMPTY');
  if (decisions.length > 50) throw new CR('Approve 50 workspaces at most', 400, 'TOO_MANY_WORKSPACES');
  const named = decisions.map(row => String(row.workspaceId || '').trim());
  if (named.some(id => !id) || named.some((id, index) => named.indexOf(id) !== index)) {
    throw new CR('Name each workspace once', 400, 'INVALID_WORKSPACE');
  }
  const confirmed = Array.isArray(input.confirmNamedWorkspaces) ? input.confirmNamedWorkspaces.map(id => String(id).trim()) : [];
  if (confirmed.length !== named.length || confirmed.some((id, index) => id !== named[index])) {
    throw new CR('Name each workspace again, in the same order, to approve across companies', 403, 'NAMED_WORKSPACE_APPROVAL_REQUIRED');
  }

  const results: NamedWorkspaceApprovalOutcome[] = [];
  for (const decision of decisions) {
    const workspaceId = String(decision.workspaceId).trim();
    try {
      const manifest = await loadReviewManifest(db, decision.manifestId);
      if (!manifest) throw new CR('Review manifest not found', 404, 'MANIFEST_NOT_FOUND');
      if (manifest.workspaceId !== workspaceId) {
        throw new CR('That manifest belongs to another workspace', 403, 'GROUP_WORKSPACE_MISMATCH');
      }
      const receipt = await approveManifestGroup(req, {
        manifestId: decision.manifestId, groupId: decision.groupId,
        ...(decision.confirmRechecked ? { confirmRechecked: decision.confirmRechecked } : {}),
        ...(decision.confirmHighRisk ? { confirmHighRisk: decision.confirmHighRisk } : {}),
      }, db);
      results.push({ workspaceId, manifestId: decision.manifestId, groupId: decision.groupId, status: receipt.status, receipt });
    } catch (error) {
      const row = refusal(error, 'Could not approve this workspace.');
      if (row.status >= 500) console.error('[named-approvals] approve failed', workspaceId, error);
      results.push({
        workspaceId, manifestId: decision.manifestId, groupId: decision.groupId,
        status: 'refused',
        code: row.code,
        message: row.message,
      });
    }
  }
  return {
    results,
    accepted: results.filter(row => row.status === 'accepted').length,
    paused: results.filter(row => row.status === 'paused').length,
    uncertain: results.filter(row => row.status === 'uncertain').length,
    refused: results.filter(row => row.status === 'refused').length,
  };
}

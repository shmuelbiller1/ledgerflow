/**
 * Shared helpers for the CRM commands (docs/design/CRM.md §3). Every command checks the workspace,
 * the role (the runner checks `roles`) and the central company scope inside its transaction.
 */
import { HttpError } from '../../../server/auth/requestUser';
import type { CommandContext } from '../../../server/commands/types';
import type { Transaction } from '../../../server/db/firestore';
import { crmStagesOf, type CrmStage, type Deal } from '../model';
import { companyScopeFor, dealInScope, type CompanyScope } from '../domain/companyScope';
import type { AxisValue } from '../domain/rules';

export function refuse(message: string, status: number, code: string): never {
  throw Object.assign(new HttpError(message, status), { code });
}

export function notFound(what = 'record'): never {
  return refuse(`That ${what} is not in this workspace.`, 404, 'NOT_FOUND');
}

export async function workspaceOf(ctx: Pick<CommandContext, 'db' | 'workspaceId' | 'workspace'>, tx?: Pick<Transaction, 'get'> | null): Promise<Record<string, unknown>> {
  if (tx) {
    const snapshot = await tx.get(ctx.db.collection('workspaces').doc(ctx.workspaceId));
    const data = snapshot.data() as Record<string, unknown> | undefined;
    if (data) return data;
  }
  return (ctx.workspace || {}) as Record<string, unknown>;
}

export function membersOf(workspace: Record<string, unknown>): string[] {
  const members = Array.isArray(workspace.members) ? workspace.members.map(String) : [];
  const roles = workspace.roles && typeof workspace.roles === 'object' ? Object.keys(workspace.roles as Record<string, unknown>) : [];
  return [...new Set([...members, ...roles])];
}

export function memberOrRefuse(workspace: Record<string, unknown>, uid: string): string {
  const clean = String(uid || '').trim();
  if (!clean || !membersOf(workspace).includes(clean)) refuse('Choose a person who is a member of this workspace.', 400, 'INVALID_INPUT');
  return clean;
}

export async function axisNodes(ctx: Pick<CommandContext, 'db' | 'workspaceId'>, tx: Pick<Transaction, 'get'>): Promise<AxisValue[]> {
  const snapshot = await tx.get(ctx.db.collection('dimensionNodes').where('workspaceId', '==', ctx.workspaceId));
  return snapshot.docs.map(doc => doc.data() as AxisValue);
}

/** The deal as this caller may see it; hidden, missing and foreign deals all answer NOT_FOUND. */
export async function scopedDeal(ctx: Pick<CommandContext, 'db' | 'workspaceId'>, tx: Pick<Transaction, 'get'>, dealId: string, scope: CompanyScope): Promise<Deal> {
  const snapshot = await tx.get(ctx.db.collection('deals').doc(dealId));
  const deal = snapshot.data() as Deal | undefined;
  if (!snapshot.exists || !deal || deal.workspaceId !== ctx.workspaceId || !dealInScope(deal, scope)) return notFound('deal');
  return deal;
}

export function stagesOf(workspace: Record<string, unknown>): CrmStage[] {
  return crmStagesOf(workspace);
}

/** Only `recordNotes` metadata is accepted from the CRM commands, so other server keys stay safe. */
export function metadataProblem(metadata: Record<string, unknown> | undefined): string | null {
  if (!metadata) return null;
  const allowed = new Set(['recordNotes', 'commentThread']);
  const unknown = Object.keys(metadata).filter(key => !allowed.has(key));
  if (unknown.length > 0) return `This command does not change these metadata fields: ${unknown.join(', ')}. Use the notes panel for notes.`;
  for (const key of allowed) if (metadata[key] !== undefined && !Array.isArray(metadata[key])) return 'Notes metadata must be a list.';
  return null;
}

/** Merge a metadata patch onto the current metadata: `recordNotes` replaces the list, other keys are kept. */
export function mergeRecordMetadata(current: Record<string, unknown> | undefined, patch: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!patch) return current;
  return { ...(current || {}), ...patch };
}

/** Clean optional text: trim, and drop an empty value. */
export function optionalText(value: string | undefined): string | undefined {
  const clean = typeof value === 'string' ? value.trim() : '';
  return clean ? clean : undefined;
}

/** Remove `undefined` values so a stored object does not carry empty keys over an update. */
export function compact(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

/**
 * The central company filter on a write. A step in a draft session is the assistant's, so it stays inside the company the
 * assistant is kept to; what a person does, and a draft a person accepted, is not limited today.
 */
export function dealScope(ctx: { db: { sandboxId?: string } }, workspace: Record<string, unknown>): CompanyScope {
  return companyScopeFor(workspace, ctx.db.sandboxId ? 'assistant' : 'person');
}

/** A lead has no company, so an assistant kept to one company cannot change one that is there: it looks missing. */
export function leadScopeOrMissing(ctx: { db: { sandboxId?: string } }, workspace: Record<string, unknown>): void {
  if (dealScope(ctx, workspace)) notFound('lead');
}

/** Linked lead or customer must exist in this workspace; a missing id and a foreign id look the same. */
export async function assertInWorkspace(ctx: Pick<CommandContext, 'db' | 'workspaceId'>, tx: Pick<Transaction, 'get'>, collection: 'leads' | 'customers', id: string, what: 'lead' | 'customer'): Promise<void> {
  const snapshot = await tx.get(ctx.db.collection(collection).doc(id));
  const data = snapshot.data() as { workspaceId?: unknown } | undefined;
  if (!snapshot.exists || !data || data.workspaceId !== ctx.workspaceId) notFound(what);
}

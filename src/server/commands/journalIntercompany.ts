import { WRITERS } from './types';
import { nonempty, integer, optionalText, trimmedNonempty, z } from '../../lib/validation';
import { isDeepStrictEqual } from 'node:util';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { computeIntercompanyIdentityHash } from '../../lib/selfBalancingDimensions';
import { lockMessage, postingLock, worldValuesOfEntry } from '../../lib/periodLock';
import { HttpError } from '../auth/requestUser';
import { isWorkspaceMemberData, FieldValue, type DocumentData, type Firestore } from '../db/firestore';
import { LEDGER_WRITER_ROLES, roleInWorkspace } from '../middleware/requireLedgerWriter';
import { ledgerCreate } from '../services/ledgerDoor';
import { writeServerAuditLog } from '../services/auditLogService';
import { formatTzDate } from '../utils/formatTzDate';
import type { CommandDefinition } from './types';
import { hasPlatformAdminOverride } from '../../areas/platform/server/platformAdminDirectory';

const bookLabels = z.record(z.string().min(1).max(64), trimmedNonempty)
  .refine(labels => Object.keys(labels).length <= 50, 'At most 50 dimension labels are supported')
  .optional();

export const intercompanyInput = z.object({
  sourceWorkspaceId: nonempty, targetWorkspaceId: nonempty, amountCents: integer,
  description: optionalText, date: optionalText, sourceAccountId: optionalText, targetAccountId: optionalText, targetAmountCents: integer.optional(),
  /** Dimension labels for both generated source-book lines; required when the source book enforces a strict axis. */
  sourceDimensions: bookLabels,
  /** Dimension labels for both generated target-book lines; required when the target book enforces a strict axis. */
  targetDimensions: bookLabels,
}).strict();
type IntercompanyPrepared = Awaited<ReturnType<typeof prepareIntercompany>>;
type IntercompanyResult = { sourceTxId: string; targetTxId: string; sharedIdentityHash: string; sourceName: string; targetName: string; sourceAmount: number; targetAmount: number };

async function authorizeTarget(ctx: Parameters<NonNullable<CommandDefinition<typeof intercompanyInput>['prepare']>>[0], targetId: string): Promise<DocumentData> {
  if (ctx.user.developerWorkspaceId && ctx.user.developerWorkspaceId !== targetId) throw new HttpError(`Forbidden: API key is scoped strictly to workspace ${ctx.user.developerWorkspaceId}`, 403);
  const ref = ctx.db.collection('workspaces').doc(targetId);
  const target = await (ctx.transaction ? ctx.transaction.get(ref) : ref.get());
  if (!target.exists) throw new HttpError('Workspace not found', 404);
  const data = target.data() || {};
  if ((!isWorkspaceMemberData(data, ctx.user, targetId) && !hasPlatformAdminOverride(ctx.user)) || (!hasPlatformAdminOverride(ctx.user) && !LEDGER_WRITER_ROLES.includes(roleInWorkspace(data, ctx.actor)))) throw new HttpError('Forbidden: changing the books requires the owner, accountant or bookkeeper role', 403);
  return data;
}

type ChartRow = DocumentData & { id: string };
/**
 * The clearing account in `workspaceId` for dealings with `partnerId` on one side: an asset ("Due From") for
 * the company sending, a liability ("Due To") for the one receiving. Returns a new, unsaved account when
 * there is none; the commit creates it in the same transaction as the entries.
 */
export function clearingAccount(accounts: ChartRow[], workspaceId: string, partnerId: string, type: 'asset' | 'liability', name: string, db: { collection(name: string): { doc(): { id: string } } }, history: ReadonlyMap<string, ReadonlySet<string>> = new Map()): ChartRow {
  // IC1b: an archived account is never chosen
  const live = accounts.filter(a => !a.isArchived && !a.archived);
  const tagged = live.find(a => a.role === 'intercompany' && a.intercompanyPartnerId === partnerId && a.type === type);
  if (tagged) return tagged;
  // a legacy account with this partner's name and no partner tag (and no other role) is reused; the commit
  // tags it (needsPartnerTag) so a second partner company with the same name gets its own account
  // owner review on #1428: only when its intercompany history names this partner alone; an account that holds
  // transfers with another company of the same name is left as it is, and this partner gets its own account
  const legacy = live.find(a => !a.intercompanyPartnerId && (!a.role || a.role === 'intercompany') && a.type === type && String(a.name || '').trim().toLowerCase() === name.toLowerCase()
    && [...(history.get(a.id) ?? [])].every(other => other === partnerId));
  if (legacy) return legacy;
  return {
    id: db.collection('chartAccounts').doc().id,
    workspaceId,
    name,
    // IC1b: the first free code in the range (1300–1399 or 2300–2399); none when the range is full
    ...freeClearingCode(accounts, type === 'asset' ? 1300 : 2300),
    type,
    subtype: type === 'asset' ? 'other_current_asset' : 'other_current_liability',
    category: type === 'asset' ? 'Receivables' : 'Payables',
    role: 'intercompany',
    intercompanyPartnerId: partnerId,
    balanceCents: 0,
    createdAt: new Date().toISOString(),
  };
}

function freeClearingCode(accounts: ChartRow[], first: number): { code?: string } {
  const taken = new Set(accounts.map(a => String(a.code ?? '').trim()));
  for (let code = first; code < first + 100; code++) if (!taken.has(String(code))) return { code: String(code) };
  return {};
}

/** For each account, the partner companies its intercompany entries name (owner review on #1428). */
export async function intercompanyPartnersByAccount(db: Firestore, workspaceId: string): Promise<Map<string, Set<string>>> {
  const entries = (await db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.isIntercompany', '==', true).get()).docs.map((d: { data(): DocumentData }) => d.data());
  const partners = new Map<string, Set<string>>();
  for (const entry of entries) {
    const meta = (entry.metadata ?? {}) as { targetWorkspaceId?: unknown; sourceWorkspaceId?: unknown };
    const partner = String(meta.targetWorkspaceId ?? meta.sourceWorkspaceId ?? '');
    for (const line of (entry.lines ?? []) as { accountId?: string }[]) {
      if (!line?.accountId) continue;
      partners.set(line.accountId, (partners.get(line.accountId) ?? new Set()).add(partner));
    }
  }
  return partners;
}

/** True when an existing clearing account chosen for `partnerId` still has to be tagged with that partner (IC1b). */
export function needsPartnerTag(account: ChartRow, chart: ChartRow[]): boolean {
  return chart.some(a => a.id === account.id) && !account.intercompanyPartnerId;
}

const STANDARD_LABEL_AXES = new Set(['project', 'department', 'location', 'class']);

/** Validate book-specific labels against that workspace's own axes before any generated line receives them. */
function bookLabelAssignments(ws: DocumentData, given: Record<string, string> | undefined, book: 'source' | 'target'): Record<string, string> {
  if (!given) return {};
  const axes = Array.isArray(ws.dimensions)
    ? (ws.dimensions as Array<{ id?: unknown }>).map(axis => String(axis?.id || '')).filter(id => id && id !== 'category')
    : [];
  const allowed = new Set([...axes, ...STANDARD_LABEL_AXES]);
  for (const id of Object.keys(given)) {
    if (!allowed.has(id)) throw new HttpError(`${ws.name || 'The workspace'} has no "${id}" dimension to label on the ${book} book.`, 400);
  }
  return { ...given };
}

function labelLine<T extends Record<string, unknown>>(line: T, labels: Record<string, string>): T {
  if (Object.keys(labels).length === 0) return line;
  return { ...line, dimensions: { ...((line.dimensions as Record<string, string> | undefined) || {}), ...labels } };
}

async function prepareIntercompany(ctx: Parameters<NonNullable<CommandDefinition<typeof intercompanyInput>['prepare']>>[0], input: z.output<typeof intercompanyInput>) {
  const { sourceWorkspaceId, targetWorkspaceId, amountCents, description, date, sourceAccountId, targetAccountId, targetAmountCents: givenTargetCents, sourceDimensions, targetDimensions } = input;
  const user = ctx.user; const db = ctx.db;
  if (sourceWorkspaceId !== ctx.workspaceId) throw new HttpError('Workspace mismatch', 403);
  // PR-024: a negative amount flips the direction of only one side across currencies, creating cash on
  // both books and breaking the Due From/Due To elimination. The amount must be a positive integer; the
  // caller expresses direction by choosing which company is the source.
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new HttpError('The intercompany amount must be a positive integer of minor units', 400);
  if (sourceWorkspaceId === targetWorkspaceId) throw new HttpError('Intercompany transfer requires two distinct workspaces; use an internal bank transfer within the same workspace.', 400);
  // Source access was checked by the runner. Target access is checked before replay, again during
  // preparation and once more in the commit transaction.
  const sourceWsData = ctx.workspace;
  const targetWsData = await authorizeTarget(ctx, targetWorkspaceId);
  // Z-19 (found by DA-09): companies in different currencies need the amount that arrives; it is
  // never converted with a guessed rate
  // A workspace that cannot say what it keeps its books in is refused: guessing dollars here would
  // decide a real transfer between companies for them.
  const bookCurrency = (ws: { name?: string; currency?: string }) => {
    const code = String(ws.currency || '').trim().toUpperCase();
    if (!code) throw new HttpError(`${ws.name || 'That company'} has no currency set, so the transfer cannot say what its books are in.`, 409);
    return code;
  };
  const sourceCurrency = bookCurrency(sourceWsData);
  const targetCurrency = bookCurrency(targetWsData);
  const sourceLabels = bookLabelAssignments(sourceWsData, sourceDimensions, 'source');
  const targetLabels = bookLabelAssignments(targetWsData, targetDimensions, 'target');
  let targetCents = amountCents;
  if (sourceCurrency !== targetCurrency) {
    if (typeof givenTargetCents !== 'number' || !Number.isSafeInteger(givenTargetCents) || givenTargetCents <= 0) {
      throw new HttpError(`${sourceWsData.name || 'One company'} keeps its books in ${sourceCurrency} and ${targetWsData.name || 'the other'} in ${targetCurrency}: say how much arrives in ${targetCurrency} (targetAmountCents).`, 400);
    }
    targetCents = givenTargetCents;
  }

  // 2. Resolve Reciprocal Clearing Accounts
  // We look for accounts marked as 'intercompany' role or named 'Intercompany'
  const [sourceAccsSnap, targetAccsSnap] = await Promise.all([
    db.collection('chartAccounts').where('workspaceId', '==', sourceWorkspaceId).get(),
    db.collection('chartAccounts').where('workspaceId', '==', targetWorkspaceId).get()
  ]);

  const sourceAccounts = sourceAccsSnap.docs.map(d => ({ id: d.id, ...d.data() } as DocumentData & { id: string }));
  const targetAccounts = targetAccsSnap.docs.map(d => ({ id: d.id, ...d.data() } as DocumentData & { id: string }));

  // IC1 (#1322): the clearing account belongs to one partner company and one direction. Picking the
  // first account named "Intercompany" booked a transfer A→C to A's "Due From B", so the pairwise
  // Due From / Due To no longer matched. A legacy account (no partner id) is still used when its name
  // is exactly the one created for this partner.
  const [sourceHistory, targetHistory] = await Promise.all([intercompanyPartnersByAccount(db, sourceWorkspaceId), intercompanyPartnersByAccount(db, targetWorkspaceId)]);
  const sourceClearing = clearingAccount(sourceAccounts, sourceWorkspaceId, targetWorkspaceId, 'asset', `Intercompany Due From ${targetWsData.name || 'Target'}`, db, sourceHistory);
  const targetClearing = clearingAccount(targetAccounts, targetWorkspaceId, sourceWorkspaceId, 'liability', `Intercompany Due To ${sourceWsData.name || 'Source'}`, db, targetHistory);

  // 3. Prepare Reciprocal Transactions
  const sourceTxId = db.collection('transactions').doc().id;
  const targetTxId = db.collection('transactions').doc().id;
  const effectiveSourceDate = date || formatTzDate(new Date(), typeof sourceWsData.timezone === 'string' ? sourceWsData.timezone : undefined);
  const sharedIdentityHash = computeIntercompanyIdentityHash({
    sourceWorkspaceId,
    targetWorkspaceId,
    sourceTxId,
    targetTxId,
    date: effectiveSourceDate,
    sourceAmountCents: amountCents,
    targetAmountCents: targetCents,
    sourceCurrency,
    targetCurrency,
  });

  // SOURCE: Dr Intercompany Clearing / Cr Cash (Asset Transfer Out)
  const sourceTx: Record<string, unknown> = {
    id: sourceTxId,
    uid: user.uid,
    workspaceId: sourceWorkspaceId,
    date: effectiveSourceDate,
    description: description || `Intercompany Transfer to ${targetWsData.name}`,
    totalAmountCents: amountCents,
    currency: sourceCurrency,
    exchangeRate: 1,
    status: 'completed',
    type: 'actual',
    metadata: { isIntercompany: true, targetWorkspaceId, targetTxId, sharedIdentityHash },
    lines: [
      {
        accountId: sourceClearing.id,
        accountName: sourceClearing.name,
        amountCents: amountCents, // Debit Due From (Asset Up)
        description: `Due From ${targetWsData.name}`
      },
      {
        accountId: sourceAccountId || sourceAccounts.find(a => a.role === 'cash' || a.subtype === 'cash')?.id,
        accountName: 'Cash/Bank',
        amountCents: -amountCents, // Credit Cash (Asset Down)
        description: `Transfer Out`
      }
    ].map(line => labelLine(line, sourceLabels))
  };

  // TARGET: Dr Asset/Expense / Cr Intercompany Clearing (Liability Up)
  const targetTx: Record<string, unknown> = {
    id: targetTxId,
    uid: user.uid,
    workspaceId: targetWorkspaceId,
    date: date || formatTzDate(new Date(), targetWsData?.timezone),
    description: description || `Intercompany Receipt from ${sourceWsData.name}`,
    totalAmountCents: targetCents,
    currency: targetCurrency,
    exchangeRate: 1,
    status: 'completed',
    type: 'actual',
    metadata: { isIntercompany: true, sourceWorkspaceId, sourceTxId, sharedIdentityHash },
    lines: [
      {
        accountId: targetAccountId || targetAccounts.find(a => a.role === 'cash' || a.subtype === 'cash')?.id,
        accountName: 'Target Account',
        amountCents: targetCents, // Debit Cash/Specified Target Account
        description: `Intercompany Receipt`
      },
      {
        accountId: targetClearing.id,
        accountName: targetClearing.name,
        amountCents: -targetCents, // Credit Due To (Liability Up)
        description: `Due To ${sourceWsData.name}`
      }
    ].map(line => labelLine(line, targetLabels))
  };

  // 4. Validate both transactions before posting
  // the clearing accounts made above are written in the same batch as the entries, so the check
  // is given each company's accounts including them (DA-09 found the first post always refused)
  const accountsOf = (list: Array<DocumentData & { id: string }>, clearing: DocumentData & { id: string }) =>
    new Map<string, { workspaceId?: string; name?: string }>([...list, clearing].map(a => [a.id, { workspaceId: a.workspaceId, name: a.name }]));
  const [validSource, validTarget] = await Promise.all([
    TransactionValidator.validateAndPrepare(sourceTx, { db, workspaceId: sourceWorkspaceId, user, wsData: sourceWsData, accountsMap: accountsOf(sourceAccounts, sourceClearing) }),
    TransactionValidator.validateAndPrepare(targetTx, { db, workspaceId: targetWorkspaceId, user, wsData: targetWsData, accountsMap: accountsOf(targetAccounts, targetClearing) })
  ]);
  return { sourceWsData, targetWsData, sourceAccounts, targetAccounts, sourceClearing, targetClearing, sourceTxId, targetTxId, sharedIdentityHash, validSource, validTarget, targetCents };
}

export const journalIntercompanyCommand: CommandDefinition<typeof intercompanyInput, IntercompanyResult, IntercompanyPrepared> = {
  name: 'journal.intercompany', apiKeyScope: 'write:transactions', input: intercompanyInput, roles: WRITERS, allowPlatformAdmin: true,
  // ID-01 (audit PR #1002): a headerless retry of the same transfer replays instead of posting twice
  implicitIdempotency: true,
  async authorizeInput(ctx, input) {
    if (input.sourceWorkspaceId !== ctx.workspaceId) throw new HttpError('Workspace mismatch', 403);
    await authorizeTarget(ctx, input.targetWorkspaceId);
  },
  prepare: prepareIntercompany,
  async handler(ctx, tx, input) {
    const p = ctx.prepared as IntercompanyPrepared;
    const targetWs = (await tx.get(ctx.db.collection('workspaces').doc(input.targetWorkspaceId))).data();
    if (!targetWs || (!isWorkspaceMemberData(targetWs, ctx.user, input.targetWorkspaceId) && !hasPlatformAdminOverride(ctx.user)) || (!hasPlatformAdminOverride(ctx.user) && !LEDGER_WRITER_ROLES.includes(roleInWorkspace(targetWs, ctx.actor)))) throw new HttpError('Forbidden: changing the books requires the owner, accountant or bookkeeper role', 403);
    // Validate the exact chart used for preparation again inside the serializable commit. A clearing
    // account or posting account changed while the entries were prepared must not slip past validation.
    const [sourceChart, targetChart] = await Promise.all([
      tx.get(ctx.db.collection('chartAccounts').where('workspaceId', '==', input.sourceWorkspaceId)),
      tx.get(ctx.db.collection('chartAccounts').where('workspaceId', '==', input.targetWorkspaceId)),
    ]);
    const canonical = (docs: Array<{ id: string; data(): DocumentData }>) => docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const ordered = (rows: Array<DocumentData & { id: string }>) => [...rows].sort((a, b) => a.id.localeCompare(b.id));
    if (!isDeepStrictEqual(canonical(sourceChart.docs), ordered(p.sourceAccounts)) || !isDeepStrictEqual(canonical(targetChart.docs), ordered(p.targetAccounts))) throw new HttpError('The chart changed while the transfer was prepared. Reload and try again.', 409);
    // the same two books, read again inside the commit: either currency changing fails the transfer;
    // a currency that disappeared compares as '', which is also a change
    const asIs = (ws: { currency?: string }) => String(ws.currency || '').trim().toUpperCase();
    if (asIs(ctx.workspace) !== asIs(p.sourceWsData) || asIs(targetWs) !== asIs(p.targetWsData)) throw new HttpError('A workspace currency changed while the transfer was prepared. Reload and try again.', 409);
    for (const [entry, workspace] of [[p.validSource, ctx.workspace], [p.validTarget, targetWs]] as const) {
      const lock = postingLock(entry.date, workspace, ctx.actor, worldValuesOfEntry(entry, workspace as never));
      if (lock) throw new HttpError(lockMessage(entry.date, lock), 400);
    }
    if (!p.sourceAccounts.some(a => a.id === p.sourceClearing.id)) tx.create(ctx.db.collection('chartAccounts').doc(p.sourceClearing.id), p.sourceClearing);
    if (!p.targetAccounts.some(a => a.id === p.targetClearing.id)) tx.create(ctx.db.collection('chartAccounts').doc(p.targetClearing.id), p.targetClearing);
    // IC1b: a reused legacy account is tagged with its partner so it is never shared with another one
    if (needsPartnerTag(p.sourceClearing, p.sourceAccounts)) tx.update(ctx.db.collection('chartAccounts').doc(p.sourceClearing.id), { role: 'intercompany', intercompanyPartnerId: input.targetWorkspaceId });
    if (needsPartnerTag(p.targetClearing, p.targetAccounts)) tx.update(ctx.db.collection('chartAccounts').doc(p.targetClearing.id), { role: 'intercompany', intercompanyPartnerId: input.sourceWorkspaceId });
    ledgerCreate(tx, ctx.db.collection('transactions').doc(p.sourceTxId), { ...p.validSource, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    ledgerCreate(tx, ctx.db.collection('transactions').doc(p.targetTxId), { ...p.validTarget, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    await writeServerAuditLog({ workspaceId: input.targetWorkspaceId, uid: ctx.actor, email: ctx.email, action: 'INTERCOMPANY_TRANSFER_POSTED', entityType: 'transaction', entityId: p.targetTxId, details: { description: `Posted intercompany receipt from ${p.sourceWsData.name}`, sourceWorkspaceId: input.sourceWorkspaceId, sourceTxId: p.sourceTxId, amountCents: p.targetCents } }, { db: ctx.db, tx });
    return { sourceTxId: p.sourceTxId, targetTxId: p.targetTxId, sharedIdentityHash: p.sharedIdentityHash, sourceName: String(p.sourceWsData.name || ''), targetName: String(p.targetWsData.name || ''), sourceAmount: input.amountCents, targetAmount: p.targetCents };
  },
  async preview(ctx, input) { const p = await prepareIntercompany(ctx, input); return { title: 'Post an intercompany transfer', lines: [`${input.sourceWorkspaceId} to ${input.targetWorkspaceId}`, 'Both entries post atomically'], accounts: [...p.validSource.lines, ...p.validTarget.lines].map(l => ({ accountId: l.accountId, accountName: l.accountName, amountCents: l.amountCents })) }; },
  audit(input, result) { return { action: 'INTERCOMPANY_TRANSFER_POSTED', entityType: 'transaction', entityId: result.sourceTxId, description: `Posted intercompany transfer out to ${result.targetName}`, details: { targetWorkspaceId: input.targetWorkspaceId, targetTxId: result.targetTxId, amountCents: result.sourceAmount } }; },
  inverse() { return null; }, risk: 'normal',
  describe: { sentence: 'Post reciprocal entries in two workspaces for an intercompany transfer; do not use it for a transfer within one workspace.', example: { sourceWorkspaceId: 'ws_one', targetWorkspaceId: 'ws_two', amountCents: 10000 }, refusals: [
    { code: 'ROLE_REQUIRED', when: 'The caller cannot write both workspaces.', next: 'Ask each workspace owner for a writer role.' },
    { code: 'CONFLICT', when: 'A workspace or chart changed during preparation.', next: 'Reload and try again.' },
    { code: 'INVALID_INPUT', when: 'Both workspaces are the same or the arriving amount in a different currency is missing.', next: 'Choose two workspaces and supply both currency amounts.' },
  ] },
};

import { trimmedText, optionalBool, unknownDict, recordId, z } from '../../lib/validation';
import { WRITERS, ACCOUNTANTS } from './types';

import { randomUUID } from 'node:crypto';

import { HttpError } from '../auth/requestUser';
import type { Transaction } from '../db/firestore';
import type { ChartAccount, Transaction as LedgerTransaction } from '../../types';
import { accountParentProblem, type AccountGroupMember } from '../../lib/accountGroups';
import { ACCOUNT_KINDS, kindIsFixed, kindsForType, type AccountKind } from '../../areas/accounting/domain/accountKind';
import { archiveMoneyProblem, receivableKindProblem } from '../../areas/accounting/domain/accountGuards';
import { inChartOrder, isCustomersAccount, openingDebitCents, resolveAccountRole, RECEIVABLE_KEYS, tradeFirst } from '../../lib/accountUtils';
import { findAccount } from '../../services/ledgerPost/postingCore';
import { isOpenInvoice } from '../../lib/txFilters';
import { liveDocumentPostings } from '../../services/ledgerPost/postingCore';
import { postedControl } from '../../lib/postedControl';
import { booksCurrency } from '../../lib/bookCurrency';
import { balancesAsOf } from '../services/balanceService';
import { todayIn } from '../services/postingContextLoader';
import { ChartAccountSchema } from '../../schemas';
import { replaceAccountId } from '../../lib/accountMerge';
import { describeUsage } from '../services/contactMergeService';
import { rowsNaming } from '../services/namedRows';
import { assertDeveloperUsageQuota } from '../services/developerUsageQuota';
import type { CommandContext, CommandDefinition } from './types';
import { hasPlatformAdminOverride } from '../../areas/platform/server/platformAdminDirectory';

const accountMissing = { code: 'NOT_FOUND', when: 'The account is not in the selected workspace.', next: 'Reload the chart and choose an account in this workspace.' };

/**
 * One account's own fields, changed as a command instead of four `updateDoc` calls.
 *
 * `ChartOfAccountsView` renamed an account, gave it a code, a description, a category or a group, archived it and
 * brought it back; `WorkpapersPanel` wrote the month's workpaper onto the account. Each was a browser write with
 * `updatedAt` typed by the tab, no audit line, and no check beyond the screen's own — and the screen's own checks are
 * exactly the two that matter, so they moved here with the write:
 *
 * - **a system account keeps its code.** The database refuses the change for a client write; a command writes as the
 *   server, so the refusal has to be repeated here or the rule would simply not apply to the new path.
 * - **a group cannot be impossible.** Same type, no loop, at most three levels: `accountParentProblem` is the same
 *   function the picker used to filter its options, called here on the chart the server reads, so a stale tab cannot
 *   put an account inside its own child.
 *
 * Archiving is one field (`archived`) rather than two, because the two halves have to agree: an archived account is
 * inactive, and an account brought back is active. Writing them separately is how a chart ends up with an account that
 * is archived and still offered in pickers.
 *
 * What it is **not**: a posting, or a balance. `openingBalanceCents` and `balanceCents` are not in the allowlist, and
 * neither is `isSystem` — an account's balance comes from the entries that name it, and an account cannot promote
 * itself to a system account to escape this command's own rule.
 */
const idSchema = recordId;
const text = (max: number) => trimmedText.max(max);

export const chartAccountUpdateInput = z.object({
  id: idSchema,
  name: text(200).min(1).optional(),
  code: text(40).optional(),
  description: text(2000).optional(),
  category: text(120).optional(),
  /** what the account is (bank, card, loan …); `null` takes the choice back, and its category and name decide again */
  subtype: z.enum(ACCOUNT_KINDS).nullable().optional(),
  /** the group this account sits inside; `null` takes it back to the top level */
  parentId: trimmedText.max(200).nullable().optional(),
  /** archive (hidden from pickers, history kept) or bring back; the two halves of the flag move together */
  archived: optionalBool,
  /** one month's workpaper: `{ '2026-01': { … } }`, merged per month rather than replaced */
  workpapers: z.record(z.string().regex(/^\d{4}-\d{2}$/, 'A workpaper month is YYYY-MM'), unknownDict).optional(),
}).strict();

/** Accounts are the shape of the books: an owner or an accountant, the same pair the database calls admin. */
const ROLES = ['owner', 'accountant'] as const;
type UpdateInput = z.output<typeof chartAccountUpdateInput>;
type AccountRow = Record<string, unknown> & { id?: string; name?: string; type?: string; isSystem?: boolean };
export type AccountSaved = { id: string; fields: string[] };

/** The chart as the grouping rule reads it: id, name, type and where each account currently sits. */async function chartOf(ctx: CommandContext, tx?: { get: (ref: never) => Promise<unknown> }): Promise<AccountGroupMember[]> {
  const query = ctx.db.collection('chartAccounts').where('workspaceId', '==', ctx.workspaceId);
  // read through the caller's transaction when there is one, so the group check sees the chart the write will land on
  const rows = (tx
    ? await (tx.get as unknown as (ref: unknown) => Promise<unknown>)(query)
    : await query.get()) as { docs: Array<{ id: string; data: () => unknown }> };
  return rows.docs.map(doc => {
    const row = doc.data() as AccountRow;
    return {
      id: doc.id,
      name: String(row.name || ''),
      type: String(row.type || ''),
      ...(typeof row.parentId === 'string' && row.parentId ? { parentId: row.parentId } : {}),
    } as AccountGroupMember;
  });
}

/** Two accounts of one chart never share a code. */
async function assertCodeIsFree(ctx: CommandContext, tx: Transaction, code: string): Promise<void> {
  const existing = await tx.get(ctx.db.collection('chartAccounts')
    .where('workspaceId', '==', ctx.workspaceId)
    .where('code', '==', code)
    .limit(1));
  if (!existing.empty) {
    const clash = existing.docs[0].data() as AccountRow;
    throw Object.assign(new HttpError(
      `Code ${code} is already used by "${String(clash.name || existing.docs[0].id)}" in this chart.`,
      409,
    ), { code: 'CONFLICT' });
  }
}

/** "Bank" belongs on an asset and "Loan" on a debt: a kind of another type would turn the account's side around. */
function assertKindFits(kind: AccountKind, account: Pick<AccountRow, 'name' | 'type'>): void {
  if (kindsForType(account.type).includes(kind)) return;
  throw Object.assign(new HttpError(`"${String(account.name || '')}" cannot be of that kind: the kind belongs to another type of account.`, 409), { code: 'CONFLICT' });
}

async function assertParentFits(ctx: CommandContext, tx: Transaction, input: Pick<AccountGroupMember, 'name' | 'type'>, parentId: string): Promise<void> {
  const chart = await chartOf(ctx, tx);
  const problem = accountParentProblem(chart, { id: '', name: input.name, type: input.type }, parentId);
  if (problem) throw Object.assign(new HttpError(problem, 409), { code: 'CONFLICT' });
}

/**
 * TB-13: what the account holds today, as the reports read it — the account's own opening figure plus every postable
 * line up to today, from the one place balances come from (`balancesAsOf`: the newest year-end snapshot and the
 * entries after it). Read when the archive is saved, never from a figure the screen sent.
 */
async function accountBalanceAt(ctx: CommandContext, id: string, existing: AccountRow): Promise<number> {
  const today = todayIn(typeof ctx.workspace.timezone === 'string' ? ctx.workspace.timezone : undefined);
  const balances = await balancesAsOf(ctx.db, ctx.workspaceId, today);
  return openingDebitCents(existing as unknown as ChartAccount) + (balances.accounts[id] || 0);
}

/**
 * TB-13: how many open invoices answer to this account. The account an invoice is booked on is the same one its
 * posting uses — the invoice's own, or the one `invoicePosting` resolves for a document that names none (the books'
 * mapping, then the first customer account in trade order). Asking the posting's own rule keeps the two from
 * disagreeing: with Retainage Receivable at 1090 and Accounts Receivable at 1100, the invoice stands on 1100.
 */
async function openInvoicesOn(ctx: CommandContext, tx: Transaction, id: string, existing: AccountRow): Promise<number> {
  if (resolveAccountRole(existing as unknown as ChartAccount) !== 'ar') return 0;
  const rows = (await tx.get(ctx.db.collection('invoices').where('workspaceId', '==', ctx.workspaceId)))
    .docs.map(doc => ({ ...(doc.data() as Record<string, unknown>), id: doc.id })) as Array<Record<string, unknown>>;
  if (!rows.length) return 0;
  const chart = (await tx.get(ctx.db.collection('chartAccounts').where('workspaceId', '==', ctx.workspaceId)))
    .docs.map(doc => ({ ...(doc.data() as AccountRow), id: doc.id })) as unknown as ChartAccount[];
  const mappings = (ctx.workspace.defaultAccountMappings || {}) as Record<string, string>;
  // the same resolution the invoice posting uses when the document names no account (src/services/ledgerPost/invoicePosting.ts)
  const controlAccount = findAccount(tradeFirst(chart), mappings, RECEIVABLE_KEYS, isCustomersAccount)?.id
    ?? inChartOrder(chart.filter(account => resolveAccountRole(account) === 'ar'))[0]?.id;
  // TB-13 review: an invoice that names no account stands where its own posting put it, not where today's default
  // would — with the receivable moved since it was issued, the debt is on the older account, and that is the one whose
  // kind cannot be taken back while the invoice is open.
  const posted = new Map<string, LedgerTransaction[]>();
  const entries = (await tx.get(ctx.db.collection('transactions').where('workspaceId', '==', ctx.workspaceId))).docs
    .map(doc => ({ ...doc.data(), id: doc.id }) as unknown as LedgerTransaction);
  for (const entry of entries) {
    const invoiceId = (entry.metadata as Record<string, unknown> | undefined)?.invoiceId;
    if (typeof invoiceId !== 'string') continue;
    posted.set(invoiceId, [...(posted.get(invoiceId) || []), entry]);
  }
  // only what still stands: an invoice reposted after its receivable mapping moved left an accrual and its reversal
  // behind, and `postedControl` reads the first issuance it finds — the older, cancelled one would protect the account
  // that no longer holds the debt and let the one that does change its kind (codex review; invoice posting drops them too)
  for (const [invoiceId, list] of posted) posted.set(invoiceId, liveDocumentPostings(list, entry => !!entry.metadata?.invoiceId));
  const standsOn = (invoice: Record<string, unknown>): string | undefined => (invoice.arAccountId as string | undefined)
    || postedControl(posted.get(String(invoice.id)) || [], chart, invoice as never)?.id
    || controlAccount;
  return rows.filter(invoice => isOpenInvoice(invoice as { status?: string }) && standsOn(invoice) === id).length;
}

export const chartAccountUpdateCommand: CommandDefinition<typeof chartAccountUpdateInput, AccountSaved> = {
  name: 'chartaccount.update', apiKeyScope: 'write:ledger',
  input: chartAccountUpdateInput,
  roles: ROLES,
  async handler(ctx: CommandContext, tx, input: UpdateInput) {
    const { id, ...fields } = input;
    const ref = ctx.db.collection('chartAccounts').doc(id);
    const snapshot = await tx.get(ref);
    const existing = snapshot.data() as AccountRow | undefined;
    if (!snapshot.exists || existing?.workspaceId !== ctx.workspaceId) {
      throw Object.assign(new HttpError('This account is not in the selected workspace.', 404), { code: 'NOT_FOUND' });
    }

    const patch: Record<string, unknown> = {};
    const changed: string[] = [];

    if (fields.name !== undefined) { patch.name = fields.name; changed.push('name'); }
    if (fields.description !== undefined) { patch.description = fields.description; changed.push('description'); }
    if (fields.category !== undefined) { patch.category = fields.category; changed.push('category'); }

    if (fields.subtype !== undefined) {
      if (kindIsFixed(existing)) {
        throw Object.assign(new HttpError(`"${String(existing.name || id)}" is a system account: what it is for is fixed.`, 409), { code: 'CONFLICT' });
      }
      if (fields.subtype) assertKindFits(fields.subtype, existing);
      // TB-13: what customers owe cannot change what it is while invoices stand on it
      const problem = receivableKindProblem(
        { ...existing, id, name: String(existing.name || id) } as unknown as ChartAccount,
        fields.subtype,
        await openInvoicesOn(ctx, tx, id, existing),
      );
      if (problem) throw Object.assign(new HttpError(problem, 409), { code: 'CONFLICT' });
      patch.subtype = fields.subtype;
      changed.push('kind');
    }

    if (fields.code !== undefined && fields.code !== existing.code) {
      if (existing.isSystem === true) {
        throw Object.assign(new HttpError(
          `"${String(existing.name || id)}" is a system account, so its code is part of how the books are read and cannot be changed.`,
          409,
        ), { code: 'CONFLICT' });
      }
      patch.code = fields.code;
      changed.push('code');
    }

    if (fields.parentId !== undefined) {
      const problem = accountParentProblem(await chartOf(ctx, tx as never), {
        id,
        name: fields.name || String(existing.name || ''),
        type: String(existing.type || ''),
      }, fields.parentId);
      if (problem) throw Object.assign(new HttpError(problem, 409), { code: 'CONFLICT' });
      patch.parentId = fields.parentId;
      changed.push('parentId');
    }

    if (fields.archived !== undefined) {
      // TB-13: archiving is hiding the account from the pickers; a cash account that still holds money is not hidden
      if (fields.archived) {
        const problem = archiveMoneyProblem(
          { ...existing, id, name: String(existing.name || id) } as unknown as ChartAccount,
          await accountBalanceAt(ctx, id, existing),
          booksCurrency(ctx.workspace),
        );
        if (problem) throw Object.assign(new HttpError(problem, 409), { code: 'CONFLICT' });
      }
      patch.isArchived = fields.archived;
      patch.isActive = !fields.archived;
      changed.push('archived');
    }

    if (fields.workpapers !== undefined) {
      // merged per month: the month this screen saved is replaced, the months it never loaded are kept
      const existingWorkpapers = (existing.workpapers || {}) as Record<string, unknown>;
      patch.workpapers = { ...existingWorkpapers, ...fields.workpapers };
      changed.push('workpapers');
    }

    if (changed.length === 0) return { id, fields: [] };
    // TB-13 review (codex): what the account *will be* is what the guard must read, not what it was. An update that
    // takes the kind back while moving the category or renaming the account could otherwise leave its open invoices on
    // an account that no longer says what customers owe — the role is asked again over every field this save changes.
    const proposed = { ...existing, ...patch, id } as unknown as ChartAccount;
    if (resolveAccountRole(existing as unknown as ChartAccount) === 'ar' && resolveAccountRole(proposed) !== 'ar') {
      const problem = receivableKindProblem(
        { ...existing, id, name: String(existing.name || id) } as unknown as ChartAccount,
        null,
        await openInvoicesOn(ctx, tx, id, existing),
        { ...proposed, id, name: String(proposed.name || id) } as unknown as ChartAccount,
      );
      if (problem) throw Object.assign(new HttpError(problem, 409), { code: 'CONFLICT' });
    }
    tx.update(ref, { ...patch, updatedAt: new Date().toISOString() });
    return { id, fields: changed };
  },
  async preview(ctx: CommandContext, input: UpdateInput) {
    const snapshot = await ctx.db.collection('chartAccounts').doc(input.id).get();
    const existing = snapshot.data() as AccountRow | undefined;
    if (!snapshot.exists || existing?.workspaceId !== ctx.workspaceId) {
      throw new HttpError('This account is not in the selected workspace.', 404);
    }
    return {
      title: `Change ${String(existing?.name || input.id)}`,
      lines: Object.keys(input).filter(key => key !== 'id').map(key => `Sets ${key}`),
    };
  },
  audit(_input: UpdateInput, result: AccountSaved) {
    return {
      action: 'CHART_ACCOUNT_UPDATED',
      entityType: 'chartAccounts',
      entityId: result.id,
      description: result.fields.length ? `Changed ${result.fields.join(', ')} on account ${result.id}` : `Saved account ${result.id} with no change`,
      details: { fields: result.fields },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Change one account\'s name, code, description, category, kind (bank, card, loan …), group, archived state or workpapers; do not use it to change a balance, which comes from the entries that name the account.',
    example: { id: 'acct_rent', name: 'Rent', parentId: 'grp_expenses' },
    refusals: [
      { code: 'CONFLICT', when: 'The code or the kind of a system account is being changed, the kind belongs to another type of account, or the group would be the wrong type, a loop, or more than three levels deep.', next: 'Leave a system account\'s code alone, and put the account in a group of its own type.' },
      { code: 'INVALID_INPUT', when: 'The payload names a field the account does not keep (a balance or `isSystem` is one), or a workpaper month is not YYYY-MM.', next: 'Send only the account\'s own fields.' },
      accountMissing,
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner or an accountant.', next: 'Ask a workspace owner or accountant to change the chart.' },
    ],
    next: [{ command: 'workspace.dimensionnode', label: 'Change what the labels say' }],
  },
};

/**
 * A new account in the chart.
 *
 * `Ledger`'s "add account" form wrote the row with `addDoc`: it typed `createdAt` and `asOfDate`, sent whatever
 * `type` the select box held, and — because nothing on the server looked — a code that was already in the chart
 * could be added a second time, which makes every report that groups by code read two accounts as one.
 *
 * Two things it promises that the browser write could not:
 *
 * - **the code is unique inside the workspace.** The check runs against the chart the server reads, so two tabs
 *   adding the same code cannot both succeed; the second is a `CONFLICT` naming the account that already has it.
 * - **the row starts where an account starts.** `balanceCents` and `openingBalanceCents` are written as zero by the
 *   command, not sent by the form: an account's balance comes from the entries that name it, and an opening figure
 *   is a transaction (the screen records it as one, in the same flow).
 */
export const chartAccountCreateInput = z.object({
  code: text(40).min(1),
  name: text(200).min(1),
  type: z.enum(['asset', 'liability', 'equity', 'income', 'revenue', 'expense']),
  category: text(120).optional(),
  /** what the account is: one of the kinds of its type */
  subtype: z.enum(ACCOUNT_KINDS).optional(),
  description: text(2000).optional(),
  parentId: trimmedText.max(200).nullable().optional(),
  /** the date the account is opened, as the row keeps it; the server stamps `createdAt` */
  asOfDate: trimmedText.max(40).optional(),
}).strict();

type CreateInput = z.output<typeof chartAccountCreateInput>;
export type AccountCreated = { id: string; code: string; name: string; created: boolean };

export const chartAccountCreateCommand: CommandDefinition<typeof chartAccountCreateInput, AccountCreated> = {
  name: 'chartaccount.create', apiKeyScope: 'write:ledger',
  input: chartAccountCreateInput,
  roles: ROLES,
  async handler(ctx: CommandContext, tx, input: CreateInput) {
    // read through the transaction, not before it: two tabs adding the same code at once both see an empty chart
    // otherwise, and both write — which is precisely the duplicate this check exists to prevent
    await assertCodeIsFree(ctx, tx, input.code);
    if (input.subtype) assertKindFits(input.subtype, input);
    if (input.parentId) await assertParentFits(ctx, tx, input, input.parentId);
    const now = new Date().toISOString();
    const ref = ctx.db.collection('chartAccounts').doc();
    const id = (ref as unknown as { id: string }).id;
    tx.set(ref, {
      id,
      workspaceId: ctx.workspaceId,
      uid: ctx.actor,
      code: input.code,
      name: input.name,
      type: input.type,
      category: input.category || input.type,
      ...(input.subtype ? { subtype: input.subtype } : {}),
      description: input.description || '',
      parentId: input.parentId || null,
      openingBalanceCents: 0,
      balanceCents: 0,
      asOfDate: input.asOfDate || now,
      createdAt: now,
      updatedAt: now,
    });
    return { id, code: input.code, name: input.name, created: true };
  },
  async preview(ctx: CommandContext, input: CreateInput) {
    const existing = await ctx.db.collection('chartAccounts')
      .where('workspaceId', '==', ctx.workspaceId)
      .where('code', '==', input.code)
      .limit(1)
      .get();
    if (!existing.empty) throw new HttpError(`Code ${input.code} is already used in this chart.`, 409);
    return {
      title: `Add the account ${input.code} ${input.name}`,
      lines: [input.type, `opens at zero on ${input.asOfDate || 'today'}`],
    };
  },
  audit(_input: CreateInput, result: AccountCreated) {
    return {
      action: 'ACCOUNT_CREATED',
      entityType: 'chartAccounts',
      entityId: result.id,
      description: `Added the account ${result.code} ${result.name}`,
      details: { code: result.code, name: result.name },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Add one account to the chart; do not use it to open an account with a balance — an opening figure is a transaction, and the account itself starts at zero.',
    example: { code: '1010', name: 'Checking', type: 'asset', category: 'Assets' },
    refusals: [
      { code: 'CONFLICT', when: 'The code is already used in this chart, or the group would be the wrong type, a loop or more than three levels deep.', next: 'Choose a free code, or put the account in a group of its own type.' },
      { code: 'INVALID_INPUT', when: 'There is no code, no name, or the type is not one of the five the books use.', next: 'Send a code, a name and asset, liability, equity, revenue or expense.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner or an accountant.', next: 'Ask a workspace owner or accountant to add the account.' },
    ],
    next: [{ command: 'chartaccount.update', label: 'Rename it or give it a description' }],
  },
};

/**
 * An empty account taken off the chart.
 *
 * `workspaceActions` deleted the row and then wrote its own audit line from the tab — the account gone, and the record
 * of who removed it stamped by the browser. The refusal that matters it did not have: an account is only deletable
 * while **nothing names it**. A transaction line, a bank-feed rule, a budget, a starting balance — any of them would
 * be left pointing at an account that no longer exists, and the reports would silently total one account short.
 *
 * So the check runs on the server, over the collections that hold an account reference, inside the transaction that
 * deletes: either the account had no entries a moment ago and is gone, or it has one and is archived instead. Archiving
 * exists for exactly that case, and the command says so in its refusal.
 */
export const chartAccountDeleteInput = z.object({ id: idSchema }).strict();
type DeleteInput = z.output<typeof chartAccountDeleteInput>;
export type AccountRemoved = { id: string; name: string };

/**
 * What still names an account, counted by kind of record: entries, documents not posted yet, repeating schedules, bank
 * rules, products, budgets, an account inside it and the books' own settings. Looked for wherever it stands
 * (namedRows.ts), so a field added later counts as well.
 */
async function whatNames(ctx: CommandContext, tx: Transaction, accountId: string, account: AccountRow): Promise<Record<string, number>> {
  const names = (data: unknown) => replaceAccountId(data, accountId, '', '').changes > 0;
  const found: Record<string, number> = {};
  const count = (table: string) => { found[table] = (found[table] ?? 0) + 1; };
  // entries are read as records, so a draft that deletes an account is checked again when they change
  const entries = await tx.get(ctx.db.collection('transactions').where('workspaceId', '==', ctx.workspaceId));
  entries.docs.forEach(doc => { if (names(doc.data())) count('transactions'); });
  const others = (await rowsNaming(ctx.db, ctx.workspaceId, accountId, tx)).filter(r => r.table !== 'transactions' && !(r.table === 'chartAccounts' && r.id === accountId));
  const rows = others.length ? await tx.getAll(...others.map(r => ctx.db.collection(r.table).doc(r.id))) : [];
  rows.forEach((row, i) => { if (names(row.data())) count(others[i].table === 'documents' ? 'savedRecords' : others[i].table); });
  if (names((await tx.get(ctx.db.collection('workspaces').doc(ctx.workspaceId))).data())) count('workspaces');
  // the reports count it from the account itself, there is no entry for it
  if (Number(account.openingBalanceCents)) count('openingBalance');
  return found;
}

export const chartAccountDeleteCommand: CommandDefinition<typeof chartAccountDeleteInput, AccountRemoved> = {
  name: 'chartaccount.delete', apiKeyScope: 'write:ledger',
  input: chartAccountDeleteInput,
  roles: ACCOUNTANTS,
  async handler(ctx: CommandContext, tx, input: DeleteInput) {
    const ref = ctx.db.collection('chartAccounts').doc(input.id);
    const snapshot = await tx.get(ref);
    const account = snapshot.data() as AccountRow | undefined;
    if (!snapshot.exists || (account as Record<string, unknown>)?.workspaceId !== ctx.workspaceId) {
      throw Object.assign(new HttpError('This account is not in the selected workspace.', 404), { code: 'NOT_FOUND' });
    }
    if (account?.isSystem) {
      throw Object.assign(new HttpError('A system account cannot be deleted; archive it instead.', 409), { code: 'CONFLICT' });
    }
    const collection = describeUsage(await whatNames(ctx, tx, input.id, account ?? {}));
    if (collection) {
      throw Object.assign(
        new HttpError(`This account is named by ${collection}, so it cannot be deleted. Archive it instead.`, 409),
        { code: 'CONFLICT' },
      );
    }
    const name = String(account?.name || '');
    tx.delete(ref);
    return { id: input.id, name };
  },
  async preview(ctx: CommandContext, input: DeleteInput) {
    const snapshot = await ctx.db.collection('chartAccounts').doc(input.id).get();
    // PR-027: a preview must not read (and reveal) a foreign workspace's record by id
    if (!snapshot.exists || (snapshot.data() as AccountRow | undefined)?.workspaceId !== ctx.workspaceId) {
      throw new HttpError('This account is not in the selected workspace.', 404);
    }
    const account = snapshot.data() as AccountRow | undefined;
    return {
      title: `Delete the account ${String(account?.code || '')} ${String(account?.name || '')}`,
      lines: ['This cannot be undone — it is only allowed while nothing names the account.'],
    };
  },
  audit(_input: DeleteInput, result: AccountRemoved) {
    return {
      action: 'DELETE_EMPTY_ACCOUNT',
      entityType: 'account',
      entityId: result.id,
      description: `Deleted the empty account ${result.name}`,
      details: { name: result.name },
    };
  },
  inverse() { return null; },
  risk: 'high',
  describe: {
    sentence: 'Delete an account that nothing names; do not use it to retire an account that has history — archiving keeps the history and hides the account from pickers.',
    example: { id: 'acc-1010' },
    refusals: [
      accountMissing,
      { code: 'CONFLICT', when: 'The account is a system account, or something names it: an entry, a document (a draft too), a schedule, a rule, a product, a budget, an account inside it or the settings.', next: 'Archive the account instead — chartaccount.update with archived: true.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner or an accountant.', next: 'Ask a workspace owner or accountant to delete the account.' },
    ],
    next: [{ command: 'chartaccount.update', label: 'Archive it instead' }],
  },
};

// The developer POST predates chartaccount.create: it accepts an integration-supplied ID, more
// account types, and optional codes. It registers metadata only, it does not set an opening balance.
const chartAccountRegisterInput = ChartAccountSchema.omit({ workspaceId: true, uid: true }).extend({
  parentId: z.string().describe('ID of the account group').nullable().optional().describe('Null or omitted for a top-level account'),
  balanceCents: ChartAccountSchema.shape.balanceCents.describe('Accepted for legacy callers but does not set the ledger balance'),
  openingBalanceCents: ChartAccountSchema.shape.openingBalanceCents.describe('Accepted for legacy callers; use a journal to post an opening balance'),
});
type RegisteredAccount = {
  id: string; workspaceId: string; name: string; type: string; code: string; parentId: string | null;
  isActive: boolean; tags: string[]; createdAt: string;
};

const SAFE_REGISTER_ACCOUNT_ID = /^[A-Za-z0-9_.:-]{1,200}$/;
const RESERVED_SYSTEM_ACCOUNT_ID = /_(?:stripe_clearing|customer_deposits)(?:_[A-Za-z0-9]+)?$/i;

function assertRegisterAccountIdAllowed(id: string | undefined): void {
  if (!id) return;
  if (!SAFE_REGISTER_ACCOUNT_ID.test(id)) {
    throw Object.assign(new HttpError('Account ID contains invalid characters.', 400), { code: 'INVALID_INPUT' });
  }
  if (RESERVED_SYSTEM_ACCOUNT_ID.test(id)) {
    throw Object.assign(
      new HttpError('That account ID is reserved for automatic payment accounts; choose another ID or omit it.', 400),
      { code: 'INVALID_INPUT' },
    );
  }
}

function accountIdConflict() {
  return Object.assign(new HttpError('Chart account ID already exists', 409), { code: 'CONFLICT' });
}

export const chartAccountRegisterCommand: CommandDefinition<typeof chartAccountRegisterInput, { account: RegisteredAccount }> = {
  name: 'chartaccount.register', apiKeyScope: 'write:ledger',
  input: chartAccountRegisterInput,
  roles: WRITERS,
  allowPlatformAdmin: true,
  async authorizeInput(ctx) {
    if (!hasPlatformAdminOverride(ctx.user)) await assertDeveloperUsageQuota(ctx.db, ctx.workspaceId, ctx.workspace, ctx.transaction);
    // Register is meant for developer integrations; sessions need owner or accountant.
    if (!ctx.user.usedApiKeyId && !ACCOUNTANTS.some(role => role === ctx.role)) {
      throw new HttpError('Only owners and accountants can register chart accounts from the screen; use an API key for integrations.', 403);
    }
  },
  async handler(ctx, tx, input) {
    assertRegisterAccountIdAllowed(input.id);
    const id = input.id || `acc_${randomUUID().replace(/-/g, '')}`;
    const ref = ctx.db.collection('chartAccounts').doc(id);
    if ((await tx.get(ref)).exists) throw accountIdConflict();
    // Codes are optional on legacy registration; only nonempty codes must be unique.
    if (input.code) await assertCodeIsFree(ctx, tx, input.code);
    if (input.parentId) await assertParentFits(ctx, tx, input, input.parentId);
    const account = {
      id, workspaceId: ctx.workspaceId, name: input.name, type: input.type, code: input.code || '',
      parentId: input.parentId || null, isActive: input.isActive ?? true, tags: input.tags || [], createdAt: new Date().toISOString(),
    };
    tx.create(ref, account);
    return { account };
  },
  async preview(ctx, input) {
    assertRegisterAccountIdAllowed(input.id);
    if (input.id && (await ctx.db.collection('chartAccounts').doc(input.id).get()).exists) throw accountIdConflict();
    return { title: `Register the account “${input.name}”`, lines: [input.type, 'Adds chart metadata only; no opening balance is set.'] };
  },
  audit(_input, { account }) {
    return {
      action: 'ACCOUNT_CREATED', entityType: 'chart_account', entityId: account.id,
      description: `Created chart account "${account.name}" (${account.type})`, details: { code: account.code, type: account.type },
    };
  },
  risk: 'normal',
  describe: {
    sentence: 'Register an account from a developer integration, optionally with a caller-chosen identifier; use chartaccount.create for the chart form’s code and grouping checks, and never use this to set an opening balance.',
    example: { id: 'acc_integration_cash', name: 'Cash', type: 'asset', code: '1000' },
    refusals: [
      { code: 'CONFLICT', when: 'The requested ID is already taken.', next: 'Use a new ID, or read the chart before retrying.' },
      { code: 'INVALID_INPUT', when: 'The name, type or other account fields do not pass validation.', next: 'Check the chart account schema.' },
      { code: 'PAYMENT_REQUIRED', when: 'The developer API credit balance is exhausted.', next: 'Restore the workspace credit balance before registering accounts.' },
      { code: 'QUOTA_EXCEEDED', when: 'The developer API spending limit was reached.', next: 'Ask the workspace administrator to review the limit before importing the chart.' },
    ],
  },
};

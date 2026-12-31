import { z } from '../../lib/validation';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { addDaysYMD } from '../../lib/calendarDate';
import { byCodeUnit } from '../../lib/codeUnitOrder';
import { WORLD_CURRENCIES } from '../../lib/currencyMinorUnits';
import { planCurrencyMove, type MoveBlocker, type MoveDocument, type MovePlan } from '../../lib/moveHomeCurrency';
import { CARRIED_TABLES, copyForNewBooks, type BookRow } from '../../lib/newBooksCopy';
import { isOpeningBalanceEquity, OPENING_BALANCE_TYPE } from '../../lib/openingBalances';
import { openingBalanceDocument } from '../../lib/partyOpeningBalance';
import type { Bill, ChartAccount, Invoice, Transaction, Workspace } from '../../types';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { postBillLedger } from '../../services/ledgerPost/billPosting';
import { postInvoiceLedger } from '../../services/ledgerPost/invoicePosting';
import type { LedgerPostContext, PostableTransaction } from '../../services/ledgerPost/postingCore';
import { FieldValue } from '../db/firestore';
import { readCurrencyRows } from '../db/pg/currencyCorrectionRows';
import { writeServerAuditLog } from '../services/auditLogService';
import { todayIn } from '../services/postingContextLoader';
import { activeCoveringGrants, mirrorForOutcome } from '../services/platformGrantService';
import { assertEntityCapacity } from '../services/planLimitEnforcement';
import { ledgerCreate } from '../services/ledgerDoor';
import { CommandRefusal } from '../utils/commandExecutor';
import { OWNERS, type CommandContext, type CommandDefinition } from './types';

const code = z.string().trim().length(3).transform(value => value.toUpperCase());
const day = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
/** `from`: the currency the person saw as the books' own. `rates`: what one of each currency is worth in `to` on `date`. */
export const moveCurrencyInput = z.object({
  from: code, to: code, date: day,
  rates: z.record(z.string().regex(/^[A-Z]{3}$/), z.number().positive().max(1e9)),
  name: z.string().trim().min(1).max(120).optional(),
}).strict();
type Input = z.output<typeof moveCurrencyInput>;
interface MoveResult { workspaceId: string; newWorkspaceId: string; name: string; from: string; to: string; date: string; records: number; documents: number }

/** Read at most this many rows of the old books, and write at most this many into the new ones, in one save. */
const MOST_READ = 25_000;
const MOST_WRITTEN = 5_000;
/** What has to be set up again in the new books, by the name the screen knows it by. */
const NOT_CARRIED = ['recurring', 'budgets', 'estimates', 'purchaseOrders', 'employees', 'inventory', 'bankLines'] as const;
const TABLES = [...CARRIED_TABLES, 'transactions', 'invoices', 'bills', 'fixedAssets', 'assets', 'loans', ...NOT_CARRIED];

type Blocker = MoveBlocker | 'tooMany' | 'future';
const WHY: Record<Blocker, string> = {
  sameCurrency: 'the new currency is the one the books already use',
  laterEntries: 'something is recorded on or after the chosen day',
  future: 'the chosen day is still to come, and these books would close before it',
  rate: 'an exchange rate is missing',
  receivables: 'the unpaid invoices do not add up to what customers owe in the ledger; apply or refund open credits first',
  payables: 'the unpaid bills do not add up to what is owed to vendors in the ledger; apply open credits first',
  bankCurrency: 'an account in another currency holds amounts that were recorded in the home currency',
  noEquity: 'there is no "Opening Balance Equity" account',
  drafts: 'prepared work is still waiting for someone’s review',
  stock: 'there is stock on hand',
  assets: 'there are fixed assets with their own depreciation',
  loans: 'there are loans with their own payment plan',
  splitLabels: 'an entry is divided over labels by percentages',
  tooMany: 'there are too many records for one move',
};

interface Found { plan: MovePlan; rows: BookRow[]; carried: number; left: Record<string, number> }
type Reader = Parameters<typeof readCurrencyRows>[0];
const open = (row: BookRow) => !['disposed', 'closed', 'paid', 'void', 'archived'].includes(String(row.data.status || ''));

async function look(ctx: Pick<CommandContext, 'workspaceId' | 'actor'>, workspace: Record<string, unknown>, reader: Reader, input: Input): Promise<Found> {
  if (workspace.uid !== ctx.actor) throw new CommandRefusal('Only the person whose account these books belong to can move them', 403, 'ROLE_REQUIRED');
  const home = bookCurrencyFrom(workspace as never);
  if (!home) throw new CommandRefusal('Set the currency of these books first', 409, 'CURRENCY_REQUIRED');
  if (home !== input.from) throw new CommandRefusal(`These books are kept in ${home}. Reload the page and look again.`, 409, 'CONFLICT');
  if (!(WORLD_CURRENCIES as readonly string[]).includes(input.to)) throw new CommandRefusal('Choose a currency from the list', 400, 'INVALID_INPUT');
  if (Number.isNaN(Date.parse(`${input.date}T00:00:00Z`)) || new Date(`${input.date}T00:00:00Z`).toISOString().slice(0, 10) !== input.date) throw new CommandRefusal('Choose a real day', 400, 'INVALID_INPUT');

  const { rows, tooMany, openDrafts } = await readCurrencyRows(reader, ctx.workspaceId, TABLES, MOST_READ, true);
  const of = <T>(table: string) => rows.filter(row => row.collection === table).map(row => ({ ...row.data, id: row.id }) as T);
  const plan = planCurrencyMove({
    from: home, accounts: of<ChartAccount>('chartAccounts'), transactions: of<Transaction>('transactions'), invoices: of<Invoice>('invoices'), bills: of<Bill>('bills'), openDrafts,
    stockItems: rows.filter(row => row.collection === 'inventory' && Number(row.data.quantityAtHand) !== 0 && row.data.itemType !== 'service').length,
    fixedAssets: rows.filter(row => (row.collection === 'fixedAssets' || row.collection === 'assets') && open(row)).length,
    loans: rows.filter(row => row.collection === 'loans' && open(row)).length,
  }, input);
  const carried = rows.filter(row => (CARRIED_TABLES as readonly string[]).includes(row.collection)).length;
  const blockers: Blocker[] = [...plan.blockers];
  // tomorrow is allowed: someone who already recorded today's work can still move tonight
  if (input.date > addDaysYMD(todayIn(workspace.timezone as string | undefined), 1)) blockers.push('future');
  if (tooMany || carried + plan.documents.length * 2 > MOST_WRITTEN) blockers.push('tooMany');
  if (blockers.length) {
    throw new CommandRefusal(`These books cannot move yet: ${blockers.map(blocker => WHY[blocker]).join('; ')}. Nothing was changed.`, 409, 'CONFLICT', {
      blockers, missingRates: plan.missingRates, receivablesGapCents: plan.receivablesGapCents, payablesGapCents: plan.payablesGapCents,
    });
  }
  return { plan, rows, carried, left: {
    ...Object.fromEntries(NOT_CARRIED.map(table => [table, rows.filter(row => row.collection === table).length])),
    draftDocuments: rows.filter(row => (row.collection === 'invoices' || row.collection === 'bills') && row.data.status === 'draft').length,
  } };
}

/** What is still owed on one document, as the unpaid invoice or bill the new books start with. Its labels follow its lines. */
function openDocument(old: Record<string, unknown>, item: MoveDocument, party: { id: string; name: string }, equity: ChartAccount): Record<string, unknown> {
  const date = String(old.date || old.issueDate || '').slice(0, 10);
  const detail = { number: String(old.number || ''), dueDate: String(old.dueDate || date).slice(0, 10) };
  const base = item.side === 'customer'
    ? openingBalanceDocument('customer', party, equity, item.openCents, date, item.currency, detail)
    : openingBalanceDocument('vendor', party, equity, item.openCents, date, item.currency, detail);
  const lines = ((item.side === 'customer' ? old.items : old.splits) ?? []) as Array<{ amountCents?: number; dimensions?: Record<string, string> }>;
  const keyOf = (label: Record<string, string> | undefined) => JSON.stringify(Object.entries(label ?? {}).sort(([a], [b]) => byCodeUnit(a, b)));
  const labels = [...new Map(lines.map(line => [keyOf(line.dimensions), line.dimensions ?? {}])).values()];
  const weights = labels.map(label => lines.filter(line => keyOf(line.dimensions) === keyOf(label))
    .reduce((sum, line) => sum + Math.max(0, Number(line.amountCents) || 0), 0));
  const whole = weights.reduce((sum, weight) => sum + weight, 0);
  let left = item.openCents;
  // the last label takes what rounding left, so the parts are exactly what is owed
  const parts = whole > 0 ? weights.map((weight, i) => {
    const amount = i === weights.length - 1 ? left : Math.min(left, Number((BigInt(item.openCents) * BigInt(weight)) / BigInt(whole)));
    left -= amount;
    return { amount, label: labels[i] };
  }).filter(part => part.amount > 0) : [{ amount: item.openCents, label: labels.length === 1 ? labels[0] : {} }];
  const labelled = (label: Record<string, string>) => (Object.keys(label).length ? { dimensions: label } : {});
  return {
    ...base, exchangeRate: item.exchangeRate,
    ...(item.side === 'customer'
      ? { items: parts.map((part, i) => ({ id: `opening-${i + 1}`, description: 'Still owed when the books moved', quantity: 1, rateCents: part.amount, amountCents: part.amount, accountId: equity.id, ...labelled(part.label) })) }
      : { splits: parts.map(part => ({ accountId: equity.id, amountCents: part.amount, description: 'Still owed when the books moved', ...labelled(part.label) })) }),
    metadata: { ...(base.metadata as object), movedFrom: { documentId: item.id, amountCents: Number(old.amountCents) || 0 } },
  };
}

/**
 * The business moved to another home currency (#1319 ANY-8 b). New books open on the chosen day with the same customers,
 * vendors, accounts, labels and rules, the balances at the confirmed rate, and the unpaid invoices and bills in their own
 * currency. The old books become read only. All in one transaction, so nobody ever meets half a move.
 */
export const workspaceMoveCurrencyCommand: CommandDefinition<typeof moveCurrencyInput, MoveResult> = {
  name: 'workspace.movecurrency', apiKeyScope: 'write:workspaces', peopleOnly: true, input: moveCurrencyInput, roles: OWNERS,
  async handler(ctx, tx, input) {
    const { db, workspaceId, actor } = ctx;
    const ref = db.collection('workspaces').doc(workspaceId);
    const old = (await tx.get(ref)).data() as Record<string, unknown>;
    const { plan, rows, carried } = await look(ctx, old, tx, input);
    const now = new Date().toISOString();
    const newRef = db.collection('workspaces').doc();
    const id = newRef.id;
    const rate = input.rates[input.from];
    const copy = copyForNewBooks(rows, old, { fromWorkspace: workspaceId, toWorkspace: id, uid: actor, now, from: input.from, to: input.to, rate, newId: table => db.collection(table).doc().id });

    const oldName = String(old.name || 'Books');
    const name = input.name || `${oldName} (${input.to})`.slice(0, 120);
    const workspace: Record<string, unknown> = {
      ...copy.settings, uid: actor, name, currency: input.to, createdAt: now, updatedAt: now, ownerEmail: ctx.email || '', ownerName: String((ctx.user as { name?: string }).name || ''),
      openingBalanceDate: input.date, setupCompletedAt: now, movedFrom: { workspaceId, name: oldName, currency: input.from, date: input.date, rate },
    };
    await assertEntityCapacity(tx, db, actor, id, new Date());
    const covering = await activeCoveringGrants(db, [actor], id, new Date(), tx);
    const mirror = covering.length ? mirrorForOutcome(workspace, covering, null, now) : {};

    const newId = (oldId: string) => copy.ids.get(oldId) ?? oldId;
    const accounts = copy.rows.filter(row => row.collection === 'chartAccounts').map(row => ({ ...row.data, id: row.id }) as unknown as ChartAccount);
    const equity = accounts.find(account => isOpeningBalanceEquity(account) && !account.isArchived)!;
    const validation = { workspaceId: id, user: { uid: actor }, wsData: workspace as never, db, accountsMap: new Map(accounts.map(account => [account.id, { ...account, workspaceId: id }])) };
    const certified = async (entry: Record<string, unknown>, openingBalance = false) => {
      try { return await TransactionValidator.validateAndPrepare({ ...entry, id: db.collection('transactions').doc().id, workspaceId: id, uid: actor } as never, validation, undefined, undefined, openingBalance ? { openingBalance: true } : undefined); }
      catch (error) { throw new CommandRefusal(`The opening entries of the new books could not be made: ${error instanceof Error ? error.message : String(error)}. Nothing was changed.`, 409, 'CONFLICT'); }
    };

    const entries: Transaction[] = [];
    for (const entry of plan.entries) {
      entries.push(await certified({
        date: input.date, description: `Opening balances from ${oldName}`, currency: entry.currency, exchangeRate: entry.exchangeRate, status: 'completed', type: 'actual',
        lines: entry.lines.map(line => ({ ...line, accountId: newId(line.accountId), description: 'Opening balance' })), metadata: { type: OPENING_BALANCE_TYPE },
      }, true));
    }

    const byId = new Map(rows.filter(row => row.collection === 'invoices' || row.collection === 'bills').map(row => [`${row.collection}/${row.id}`, row.data]));
    const documents: Array<{ table: 'invoices' | 'bills'; id: string; data: Record<string, unknown> }> = [];
    for (const item of plan.documents) {
      const table = item.side === 'customer' ? 'invoices' : 'bills';
      const before = byId.get(`${table}/${item.id}`)!;
      const party = item.side === 'customer' ? { id: String(before.customerId || ''), name: String(before.customerName || '') } : { id: String(before.vendorId || ''), name: String(before.vendorName || '') };
      const docId = db.collection(table).doc().id;
      const data = { ...openDocument(before, item, { ...party, id: newId(party.id) }, equity), id: docId, uid: actor, workspaceId: id, createdAt: now, updatedAt: now };
      const capture: Array<{ txs: PostableTransaction[] }> = [];
      const context: LedgerPostContext = { accounts, transactions: [], workspaces: [{ ...workspace, id } as unknown as Workspace], inventory: [], invoices: [], uid: actor, today: input.date, capture, lockChecked: true };
      try {
        if (table === 'invoices') await postInvoiceLedger(docId, data as Partial<Invoice>, id, actor, undefined, context);
        else await postBillLedger(docId, data as Partial<Bill>, id, actor, undefined, context);
      } catch (error) {
        throw new CommandRefusal(`${String(before.number || 'A document')} could not be carried over: ${error instanceof Error ? error.message : String(error)}. Nothing was changed.`, 409, 'CONFLICT');
      }
      for (const entry of capture.flatMap(batch => batch.txs)) entries.push(await certified(entry as unknown as Record<string, unknown>));
      documents.push({ table, id: docId, data });
    }

    // the old books are what the person can always go back to: nothing in them changes but this one mark
    tx.set(newRef, { ...workspace, ...mirror });
    for (const row of copy.rows) tx.set(db.collection(row.collection).doc(row.id), row.data);
    for (const row of documents) tx.set(db.collection(row.table).doc(row.id), row.data);
    for (const entry of entries) ledgerCreate(tx, db.collection('transactions').doc(entry.id), { ...entry, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() } as never);
    tx.update(ref, { movedTo: { workspaceId: id, name, currency: input.to, date: input.date, rate }, updatedAt: now });
    await writeServerAuditLog({
      workspaceId: id, uid: actor, email: ctx.email, action: 'WORKSPACE_CREATED', entityType: 'workspace', entityId: id,
      details: { description: `Opened from “${oldName}” when the business moved from ${input.from} to ${input.to} on ${input.date}, at ${rate}`, rates: input.rates },
    }, { db, tx });
    return { workspaceId, newWorkspaceId: id, name, from: input.from, to: input.to, date: input.date, records: carried, documents: documents.length };
  },
  async preview(ctx, input) {
    const { plan, carried, left } = await look(ctx, ctx.workspace as Record<string, unknown>, ctx.db, input);
    return {
      title: `Move these books from ${input.from} to ${input.to} on ${input.date}`,
      lines: [
        `New books open in ${input.to} on ${input.date} with ${carried} customers, vendors, accounts, labels and rules`,
        `${plan.documents.length} unpaid invoices and bills cross with what is still owed, each in its own currency`,
        'These books become read only and stay as they are',
      ],
      counts: { records: carried, documents: plan.documents.length, oldNetCents: plan.oldNetCents, newNetCents: plan.newNetCents, ...left },
    };
  },
  audit(_input, result) {
    return {
      action: 'BOOKS_MOVED', entityType: 'workspaces', entityId: result.workspaceId,
      description: `The business moved from ${result.from} to ${result.to} on ${result.date}: the work goes on in “${result.name}” and these books are read only`,
      details: { newWorkspaceId: result.newWorkspaceId, from: result.from, to: result.to, date: result.date, records: result.records, documents: result.documents },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Move a business to another home currency from a chosen day: new books open with the same customers, vendors, accounts, labels and rules and the balances at the confirmed rate, and the old books become read only; do not use it for a currency that was only picked wrong.',
    example: { from: 'USD', to: 'EUR', date: '2027-01-01', rates: { USD: 0.92 } },
    refusals: [
      { code: 'CONFLICT', when: 'Something cannot cross exactly: a missing rate, entries on or after the day, open credits, stock, fixed assets, loans or waiting work.', next: 'Settle what the answer names, then look again.' },
      { code: 'INVALID_INPUT', when: 'The currency is unknown or the day is not a real day.', next: 'Choose a currency from the list and a real day.' },
      { code: 'ENTITY_CAPACITY_EXCEEDED', when: 'The person already owns the number of sets of books their plan allows.', next: 'Upgrade the plan in Settings → Billing & Plan, or delete books you no longer need.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not the person whose account the books belong to.', next: 'Ask that person to move them.' },
      { code: 'PERSON_ONLY', when: 'The call came from an API key.', next: 'Sign in and move them in Settings → Currencies.' },
    ],
  },
};

export const reopenMovedInput = z.object({}).strict();
interface ReopenResult { workspaceId: string; newWorkspaceId: string }

/** The move was a mistake: once the new books are deleted, work can go on in the old ones, so the same days are not recorded twice. */
export const workspaceReopenMovedCommand: CommandDefinition<typeof reopenMovedInput, ReopenResult> = {
  name: 'workspace.reopenmoved', apiKeyScope: 'write:workspaces', peopleOnly: true, input: reopenMovedInput, roles: OWNERS,
  async handler(ctx, tx) {
    const ref = ctx.db.collection('workspaces').doc(ctx.workspaceId);
    const moved = (await tx.get(ref)).data()?.movedTo as { workspaceId?: string } | undefined;
    if (!moved?.workspaceId) throw new CommandRefusal('These books are already open', 409, 'CONFLICT');
    const next = (await tx.get(ctx.db.collection('workspaces').doc(moved.workspaceId))).data();
    if (next && next.status !== 'pending_deletion') throw new CommandRefusal(`Delete the new books “${String(next.name || '')}” first, so the same days are not recorded twice`, 409, 'CONFLICT');
    tx.update(ref, { movedTo: FieldValue.delete(), updatedAt: new Date().toISOString() });
    return { workspaceId: ctx.workspaceId, newWorkspaceId: moved.workspaceId };
  },
  async preview() { return { title: 'Work in these books again', lines: ['They stop being read only; the new books must be deleted first'] }; },
  audit(_input, result) {
    return { action: 'BOOKS_REOPENED', entityType: 'workspaces', entityId: result.workspaceId, description: 'The move to another home currency was taken back: these books are open again', details: { newWorkspaceId: result.newWorkspaceId } };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Take back a move to another home currency after its new books were deleted, so work goes on in these books; do not use it to work in both.',
    example: {},
    refusals: [
      { code: 'CONFLICT', when: 'The new books still exist, or these books were never moved.', next: 'Delete the new books first.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not the workspace owner.', next: 'Ask the owner.' },
    ],
  },
};

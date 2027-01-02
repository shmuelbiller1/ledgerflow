import { createHash } from 'node:crypto';
import { directoryAuthorityOf } from '../../areas/platform/server/platformAdminDirectory';
import { optionalNonempty, nonempty, positiveNumber, z } from '../../lib/validation';
import type { Transaction, Workspace } from '../../types';
import { buildSelfProvingEliminations, computeMultiEntityCloseStatus, type SelfProvingEliminationReport } from '../../lib/selfBalancingDimensions';
import { isWorkspaceMemberData, FieldValue } from '../db/firestore';
import { roleInWorkspace } from '../middleware/requireLedgerWriter';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { ledgerCreate } from '../services/ledgerDoor';
import { postingLock, lockMessage, worldValuesOfEntry } from '../../lib/periodLock';
import { lookupFreeFxRate } from '../services/freeFxRates';
import { CommandRefusal } from '../utils/commandExecutor';
import type { CommandContext, CommandDefinition } from './types';
import { carriesPlatformAdminClaim } from '../../areas/platform/server/platformAdminDirectory';

function isRealIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const isoDate = (field: string) => z.string().refine(isRealIsoDate, `${field} must be a real date in YYYY-MM-DD format`);

const eliminateInput = z.object({
  workspaceId: optionalNonempty,
  entityWorkspaceIds: z.array(nonempty).min(1).max(50).describe('Entity books to verify along with the primary workspace'),
  asOfDate: isoDate('asOfDate').optional(),
  reportingCurrency: z.string().regex(/^[A-Za-z]{3}$/, 'reportingCurrency must be a three-letter ISO currency code').transform(code => code.toUpperCase()).optional().describe('Currency for consolidated totals; defaults to the primary workspace’s currency'),
  exchangeRates: z.record(z.string(), positiveNumber).optional().describe('Positive rates for translating foreign entity books'),
  /** Missing rates are fetched from the free rate service by default. Set false to disable lookup. A rate that cannot be fetched leaves the pair quarantined as unsupported_translation — never guessed. */
  fetchRates: z.boolean().optional().describe('Fetch missing historical rates from the free rate service (default true); false disables lookup'),
});
type Input = z.output<typeof eliminateInput>;

const postInput = eliminateInput.extend({
  /** The date the elimination entries post on; defaults to asOfDate (or today). Must be open in every entity book. */
  postDate: isoDate('postDate').optional(),
});
type PostInput = z.output<typeof postInput>;

const roles = ['owner', 'accountant', 'bookkeeper'] as const;
export const consolidationRoleError = 'Only owners, accountants and bookkeepers can run intercompany eliminations';

function entityIdsOf(workspaceId: string, input: Input) {
  return [...new Set([workspaceId, ...input.entityWorkspaceIds])];
}

function assertEntityAccess(user: CommandContext['user'], id: string, data: Record<string, unknown> | undefined): asserts data is Record<string, unknown> {
  if (user.developerWorkspaceId && user.developerWorkspaceId !== id) {
    throw new CommandRefusal(`Forbidden: API key is scoped strictly to workspace ${user.developerWorkspaceId}`, 403, 'WORKSPACE_SCOPE');
  }
  if (!data) throw new CommandRefusal('Workspace not found.', 404, 'WORKSPACE_NOT_FOUND');
  if (!isWorkspaceMemberData(data, user, id) && !carriesPlatformAdminClaim(user)) {
    throw new CommandRefusal('Unauthorized: You are not a member of this workspace.', 403, 'NOT_A_MEMBER');
  }
  if (!carriesPlatformAdminClaim(user) && !roles.some(role => role === roleInWorkspace(data, user.uid))) {
    throw new CommandRefusal(consolidationRoleError, 403, 'ROLE_REQUIRED');
  }
}

/**
 * #1319 Phase 1A: resolve the translation rates for consolidation. Supplied rates win; when
 * `fetchRates` is set, any currency still missing is fetched from the rate service (FxService,
 * which never guesses). A fetch that fails — service down, sandbox, unknown currency — leaves the
 * currency missing, so the pair is reported as `unsupported_translation` (quarantine) rather than
 * translated at an invented rate. Returns the merged rates plus which currencies were fetched and
 * which could not be fetched.
 */
export async function resolveConsolidationRates(
  input: Pick<Input, 'exchangeRates' | 'fetchRates' | 'asOfDate'>,
  reportingCurrency: string,
  currencies: Iterable<string>,
): Promise<{ exchangeRates: Record<string, number> | undefined; fetched: string[]; missing: string[] }> {
  const targetCurrency = reportingCurrency.trim().toUpperCase();
  const merged: Record<string, number> = Object.fromEntries(
    Object.entries(input.exchangeRates || {}).map(([code, rate]) => [code.trim().toUpperCase(), rate]),
  );
  const fetched: string[] = [];
  const missing: string[] = [];
  const needed = [...new Set([...currencies].map(c => String(c || '').trim().toUpperCase()).filter(Boolean))];
  for (const ccy of needed) {
    if (ccy === targetCurrency) continue;
    if (typeof merged[ccy] === 'number' && merged[ccy] > 0) continue;
    if (input.fetchRates === false) { missing.push(ccy); continue; }
    try {
      const rate = await lookupFreeFxRate(ccy, targetCurrency, input.asOfDate || new Date().toISOString().slice(0, 10));
      if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) {
        merged[ccy] = rate;
        fetched.push(ccy);
      } else {
        missing.push(ccy);
      }
    } catch {
      // service down, sandbox, or unknown currency: quarantine, never guess
      missing.push(ccy);
    }
  }
  return { exchangeRates: Object.keys(merged).length ? merged : undefined, fetched, missing };
}

/**
 * Reporting currency is the explicit input, else the primary entity book's own currency. Never a
 * guessed dollar: if neither exists the request is refused so no amount is translated implicitly.
 */
export function resolveReportingCurrency(
  input: Pick<Input, 'reportingCurrency'>,
  entityData: ReadonlyArray<{ workspace: Pick<Workspace, 'currency'> }>,
): string {
  const explicit = String(input.reportingCurrency || '').trim().toUpperCase();
  if (explicit) return explicit;
  const primary = String(entityData[0]?.workspace?.currency || '').trim().toUpperCase();
  if (primary) return primary;
  throw new CommandRefusal(
    'A reporting currency is required: set reportingCurrency or give the primary entity book a currency.',
    400, 'INVALID_INPUT',
  );
}

function verify(
  entityData: Array<{ workspace: Workspace; transactions: Transaction[] }>,
  input: Input,
  reportingCurrency: string,
  exchangeRates?: Record<string, number>,
) {
  const effectiveDate = input.asOfDate || new Date().toISOString().slice(0, 10);
  const translation = {
    reportingCurrency: reportingCurrency.trim().toUpperCase(),
    exchangeRates: exchangeRates ?? input.exchangeRates,
  };
  const report = buildSelfProvingEliminations(
    entityData.map(e => ({ workspaceId: e.workspace.id, currency: e.workspace.currency, transactions: e.transactions })),
    effectiveDate, translation,
  );
  return { report, closeStatus: computeMultiEntityCloseStatus(entityData, effectiveDate, translation), effectiveDate, reportingCurrency: translation.reportingCurrency };
}

async function authorizeEntityBooks(ctx: Pick<CommandContext, 'db' | 'user' | 'workspaceId' | 'transaction'>, input: Input) {
  // Check secondary books even on a replay; the cached result contains their figures.
  for (const id of entityIdsOf(ctx.workspaceId, input)) {
    if (id === ctx.workspaceId) continue;
    if (ctx.user.developerWorkspaceId) {
      throw new CommandRefusal(`Forbidden: API key is scoped strictly to workspace ${ctx.user.developerWorkspaceId}`, 403, 'WORKSPACE_SCOPE');
    }
    const ref = ctx.db.collection('workspaces').doc(id);
    const snapshot = await (ctx.transaction ? ctx.transaction.get(ref) : ref.get());
    assertEntityAccess(ctx.user, id, snapshot.data());
  }
}

type Verification = ReturnType<typeof verify> & { workspaceId: string; entityWorkspaceIds: string[]; fetchedRates?: string[]; missingRates?: string[]; exchangeRatesUsed?: Record<string, number> };
export const consolidationVerifyCommand: CommandDefinition<typeof eliminateInput, Verification, Verification> = {
  name: 'consolidation.verify',
  input: eliminateInput,
  roles,
  allowPlatformAdmin: true,
  apiKeyScope: 'write:transactions',
  authorizeInput: authorizeEntityBooks,
  async prepare(ctx, input) {
    const entityWorkspaceIds = entityIdsOf(ctx.workspaceId, input);
    const entityData = [];
    for (const id of entityWorkspaceIds) {
      const data = id === ctx.workspaceId ? ctx.workspace : (await ctx.db.collection('workspaces').doc(id).get()).data();
      assertEntityAccess(ctx.user, id, data);
      const entries = await ctx.db.collection('transactions').where('workspaceId', '==', id).get();
      entityData.push({ workspace: { ...(data as unknown as Workspace), id }, transactions: entries.docs.map(d => ({ ...(d.data() as Transaction), id: d.id })) });
    }
    const reportingCurrency = resolveReportingCurrency(input, entityData);
    const currencies = entityData.map(e => e.workspace.currency || 'UNKNOWN');
    const { exchangeRates, fetched, missing } = await resolveConsolidationRates(input, reportingCurrency, currencies);
    return { workspaceId: ctx.workspaceId, entityWorkspaceIds, ...verify(entityData, input, reportingCurrency, exchangeRates), fetchedRates: fetched, missingRates: missing, exchangeRatesUsed: exchangeRates };
  },
  async handler(ctx, tx, input) {
    // The runner has refreshed the primary. Recheck access on point reads only, before writing the audit.
    for (const id of entityIdsOf(ctx.workspaceId, input)) {
      const data = id === ctx.workspaceId ? ctx.workspace : (await tx.get(ctx.db.collection('workspaces').doc(id))).data();
      assertEntityAccess(ctx.user, id, data);
    }
    return ctx.prepared as Verification;
  },
  async preview(ctx, input) {
    const count = entityIdsOf(ctx.workspaceId, input).length;
    return { title: 'Verify intercompany eliminations', lines: [`Checks ${count} ${count === 1 ? 'entity' : 'entities'} as of ${input.asOfDate || 'today'}.`, 'Records the verification in the audit trail; does not post entries or close a period.'] };
  },
  audit(_input, { workspaceId, entityWorkspaceIds, report, effectiveDate, fetchedRates = [], missingRates = [], exchangeRatesUsed = {} }) {
    return {
      action: 'CONSOLIDATION_ELIMINATIONS_VERIFIED', entityType: 'consolidation', entityId: workspaceId,
      description: `Verified intercompany eliminations across ${entityWorkspaceIds.length} entities as of ${effectiveDate}`,
      details: { entityWorkspaceIds, asOfDate: effectiveDate, selfProving: report.selfProving, matchedCount: report.matchedCount,
        discrepancyCount: report.discrepancyCount, totalEliminatedCents: report.totalEliminatedCents,
        ...(fetchedRates.length ? { fetchedRates } : {}),
        ...(missingRates.length ? { missingRates } : {}),
        ...(Object.keys(exchangeRatesUsed).length ? { exchangeRatesUsed } : {}) },
    };
  },
  risk: 'normal',
  describe: {
    sentence: 'Verify and audit intercompany eliminations and close status across authorized entity books; use it to check the figures, not to post elimination entries or close a period.',
    example: { entityWorkspaceIds: ['ws_subsidiary'], asOfDate: '2026-10-31', reportingCurrency: 'USD' },
    refusals: [
      { code: 'ROLE_REQUIRED', when: 'The caller cannot write in one of the requested books.', next: 'Ask for an appropriate role there or leave that book out.' },
      { code: 'WORKSPACE_SCOPE', when: 'A scoped key asks for more than its own book.', next: 'Use a person with access to all the books.' },
      { code: 'INVALID_INPUT', when: 'No entities were supplied or a date or exchange rate is invalid.', next: 'Supply the entities and check the date and exchange rates.' },
    ],
  },
};

// --------------------------------------------------------------------------- posteliminations

/** Deterministic id for one elimination entry: a retry posts nothing twice. */
export function eliminationEntryId(pairKey: string, workspaceId: string, asOfDate: string): string {
  const digest = createHash('sha256').update(`${pairKey}\0${workspaceId}\0${asOfDate}`, 'utf8').digest('hex').slice(0, 24);
  return `elim_${digest}`;
}

type ChartRow = Record<string, unknown> & { id: string };

function isActiveEquityAccount(account: ChartRow): boolean {
  if (account.archived === true || account.isArchived === true || account.isActive === false || account.deletedAt) return false;
  return String(account.type || '').trim().toLowerCase() === 'equity';
}

/** The elimination contra account in one book: explicit role 'elimination' (or the legacy exact name) that is an active equity account and not the clearing account. Creates a new unsaved row when there is none. */
export function eliminationAccount(accounts: ChartRow[], workspaceId: string, uid: string, clearingAccountId?: string): ChartRow {
  const compatible = (account: ChartRow) => isActiveEquityAccount(account) && account.id !== clearingAccountId;
  const tagged = accounts.filter(a => a.role === 'elimination');
  if (tagged.length) {
    const usable = tagged.find(compatible);
    if (!usable) throw new CommandRefusal('The tagged elimination account is archived, not an equity account, or conflicts with the intercompany clearing account.', 409, 'CONFLICT');
    return usable;
  }
  const legacyCandidates = accounts.filter(a => String(a.name || '').trim().toLowerCase() === 'intercompany elimination');
  const legacy = legacyCandidates.find(compatible);
  if (legacy) return legacy;
  if (legacyCandidates.length) throw new CommandRefusal('The existing Intercompany Elimination account is archived, not an equity account, or conflicts with the intercompany clearing account.', 409, 'CONFLICT');
  const code = '3900';
  return {
    id: `elim_account_${createHash('sha256').update(workspaceId, 'utf8').digest('hex').slice(0, 24)}`,
    workspaceId,
    uid,
    name: 'Intercompany Elimination',
    ...(accounts.some(a => a.code === code) ? {} : { code }),
    type: 'equity',
    subtype: 'other_equity',
    category: 'Equity',
    description: 'System-generated contra account for consolidation elimination journals.',
    parentId: null,
    openingBalanceCents: 0,
    balanceCents: 0,
    asOfDate: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

/** Builds the elimination journal in the book's home currency; reporting translation stays in metadata. */
export function eliminationJournalEntry(params: {
  entryId: string;
  workspaceId: string;
  uid: string;
  postDate: string;
  effectiveDate: string;
  currency: string;
  reportingCurrency: string;
  reportingAmountCents: number;
  exchangeRateToReporting?: number;
  line: { accountId: string; accountName: string; amountCents: number; memo: string };
  contra: { id: string; name?: unknown };
  pair: { pairKey: string; sourceTxId: string; targetTxId: string | null; sharedIdentityHash: string | null };
  entityWorkspaceIds?: string[];
}): Record<string, unknown> {
  const { entryId, workspaceId, uid, postDate, effectiveDate, currency, reportingCurrency,
    reportingAmountCents, exchangeRateToReporting, line, contra, pair, entityWorkspaceIds } = params;
  return {
    id: entryId,
    uid,
    workspaceId,
    date: postDate,
    description: `Consolidation elimination: ${line.memo}`,
    totalAmountCents: Math.abs(line.amountCents),
    currency,
    // Consolidation journals form a consolidation-only layer: they are completed entries but
    // isPostable excludes them from standalone/group ledgers, reports, trial balance and exports,
    // while the group report eliminates the source pair itself. Explicit metadata records the
    // group and period scope of the adjustment.
    status: 'completed',
    type: 'actual',
    metadata: {
      isElimination: true,
      consolidationOnly: true,
      consolidationScope: 'group',
      consolidationEntityWorkspaceIds: entityWorkspaceIds ?? [workspaceId],
      consolidationPeriod: effectiveDate,
      pairKey: pair.pairKey,
      sourceTxId: pair.sourceTxId,
      targetTxId: pair.targetTxId,
      sharedIdentityHash: pair.sharedIdentityHash,
      consolidationAsOf: effectiveDate,
      reportingCurrency,
      reportingAmountCents,
      reportingLines: [
        { accountId: line.accountId, reportingAmountCents },
        { accountId: contra.id, reportingAmountCents: -reportingAmountCents },
      ],
      ...(currency !== reportingCurrency && exchangeRateToReporting !== undefined
        ? { consolidationRateToReporting: exchangeRateToReporting }
        : {}),
    },
    lines: [
      {
        accountId: line.accountId,
        accountName: line.accountName,
        amountCents: line.amountCents,
        description: line.memo,
      },
      {
        accountId: contra.id,
        accountName: contra.name,
        amountCents: -line.amountCents,
        description: `Elimination contra: ${line.memo}`,
      },
    ],
  };
}

interface ReversalIndex {
  dateByReversalId: Map<string, string>;
  dateByTarget: Map<string, string>;
}

function buildReversalIndex(transactions: readonly Transaction[]): ReversalIndex {
  const dateByReversalId = new Map<string, string>();
  const dateByTarget = new Map<string, string>();
  for (const tx of transactions) {
    const meta = (tx.metadata || {}) as Record<string, unknown>;
    if (meta.isReversal !== true || typeof meta.reversesTxId !== 'string') continue;
    const day = String(tx.date || '').slice(0, 10);
    if (!day) continue;
    dateByReversalId.set(tx.id, day);
    const previous = dateByTarget.get(meta.reversesTxId);
    if (!previous || day < previous) dateByTarget.set(meta.reversesTxId, day);
  }
  return { dateByReversalId, dateByTarget };
}

function isReversedAsOf(tx: { id?: string; reversalEventId?: string }, reversals: ReversalIndex, asOfDate?: string): boolean {
  const reversalId = typeof tx.reversalEventId === 'string' ? tx.reversalEventId : '';
  const reversalDate = (reversalId ? reversals.dateByReversalId.get(reversalId) : undefined)
    ?? (tx.id ? reversals.dateByTarget.get(tx.id) : undefined);
  if (reversalDate) return !asOfDate || reversalDate <= asOfDate.slice(0, 10);
  return Boolean(reversalId);
}

export interface PriorElimination {
  entryId: string;
  effectiveDate?: string;
  reversed?: boolean;
}

/** Indexes elimination journals by workspace + source pair, tracking whether each is reversed as of an optional date. */
export function indexPriorEliminations(
  entities: ReadonlyArray<{ workspaceId: string; transactions: readonly Transaction[] }>,
  asOfDate?: string,
): Map<string, PriorElimination> {
  const index = new Map<string, PriorElimination>();
  const reversals = buildReversalIndex(entities.flatMap(entity => entity.transactions));
  for (const entity of entities) {
    for (const tx of entity.transactions) {
      const meta = (tx.metadata || {}) as Record<string, unknown>;
      if (meta.isElimination !== true || typeof meta.pairKey !== 'string') continue;
      const key = `${entity.workspaceId}\0${meta.pairKey}`;
      const reversed = isReversedAsOf(tx, reversals, asOfDate);
      const record: PriorElimination = {
        entryId: tx.id,
        ...(typeof meta.consolidationAsOf === 'string' ? { effectiveDate: meta.consolidationAsOf } : {}),
        ...(reversed ? { reversed: true } : {}),
      };
      const existing = index.get(key);
      // An unreversed journal wins over a reversed one; a re-posted active journal replaces a stale reversed record.
      if (!existing || (existing.reversed && !reversed)) index.set(key, record);
    }
  }
  return index;
}

export function priorEliminationOf(
  index: ReadonlyMap<string, PriorElimination>,
  workspaceId: string,
  pairKey: string,
): PriorElimination | undefined {
  return index.get(`${workspaceId}\0${pairKey}`);
}

/** Names a side disagreement when an elimination is active in one book and reversed or absent in another. */
export function eliminationReconciliationConflict(
  workspaceIds: readonly string[],
  pairKey: string,
  prior: ReadonlyMap<string, PriorElimination>,
): string | undefined {
  if (workspaceIds.length < 2) return undefined;
  const states = workspaceIds.map(workspaceId => priorEliminationOf(prior, workspaceId, pairKey));
  const active = states.filter(state => state && !state.reversed).length;
  const reversed = states.filter(state => state?.reversed).length;
  const absent = states.length - active - reversed;
  if (!((active > 0 && (reversed > 0 || absent > 0)) || (reversed > 0 && absent > 0))) return undefined;
  const detail = workspaceIds.map((workspaceId, index) => `${workspaceId}:${states[index] ? (states[index]!.reversed ? 'reversed' : 'active') : 'none'}`).join(', ');
  return `reconciliation_conflict: elimination state differs across entity books (${detail})`;
}

/** Refuses a posting date earlier than any matched intercompany transfer it eliminates. */
export function validateConsolidationPostDate(
  postDate: string,
  report: SelfProvingEliminationReport,
  transactions: readonly Transaction[],
): void {
  const transactionDates = new Map(transactions.map(tx => [tx.id, String(tx.date || '').slice(0, 10)]));
  const sourceDates = report.pairs
    .filter(pair => pair.status === 'matched_balanced' && pair.eliminationLines.length)
    .flatMap(pair => [pair.date, transactionDates.get(pair.sourceTxId), pair.targetTxId ? transactionDates.get(pair.targetTxId) : undefined])
    .filter((day): day is string => Boolean(day && day.length === 10));
  const latestSourceDate = sourceDates.reduce((latest, day) => day > latest ? day : latest, '');
  if (latestSourceDate && postDate < latestSourceDate) {
    throw new CommandRefusal(`postDate ${postDate} cannot be earlier than the underlying intercompany transfer (${latestSourceDate}).`, 400, 'INVALID_INPUT');
  }
}

interface PreparedElimination {
  entryId: string;
  workspaceId: string;
  pairKey: string;
  workspace: Workspace;
  account: ChartRow;
  createAccount: boolean;
  entry: Record<string, unknown>;
}

interface PostPrepared {
  /** Hashes of the transaction, chart and workspace snapshots used to prepare this post; checked in the commit transaction. */
  sourceFingerprint: string;
  workspaceId: string;
  entityWorkspaceIds: string[];
  report: ReturnType<typeof verify>['report'];
  closeStatus: ReturnType<typeof verify>['closeStatus'];
  effectiveDate: string;
  postDate: string;
  reportingCurrency: string;
  fetchedRates: string[];
  missingRates: string[];
  exchangeRatesUsed?: Record<string, number>;
  entries: PreparedElimination[];
  skipped: Array<{ pairKey: string; workspaceId: string; reason: string }>;
  quarantined: Array<{ pairKey: string; reason: string }>;
}

function stableSnapshot(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSnapshot).join(',')}]`;
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort((a, b) => a.localeCompare(b)).map(key => `${JSON.stringify(key)}:${stableSnapshot(object[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

function fingerprint(rows: Array<{ id: string; data: Record<string, unknown> }>): string {
  const canonical = rows.slice().sort((a, b) => a.id.localeCompare(b.id)).map(row => `${row.id}:${stableSnapshot(row.data)}`).join('\\n');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

async function preparePost(ctx: Pick<CommandContext, 'db' | 'workspace' | 'user' | 'actor' | 'workspaceId'>, input: PostInput): Promise<PostPrepared> {
  const entityWorkspaceIds = entityIdsOf(ctx.workspaceId, input);
  const entityData: Array<{ workspace: Workspace; transactions: Transaction[] }> = [];
  const workspaces = new Map<string, Workspace>();
  const sourceRows: Array<{ id: string; data: Record<string, unknown> }> = [];
  for (const id of entityWorkspaceIds) {
    const data = id === ctx.workspaceId ? ctx.workspace : (await ctx.db.collection('workspaces').doc(id).get()).data();
    assertEntityAccess(ctx.user, id, data);
    sourceRows.push({ id: `workspaces/${id}`, data: data as Record<string, unknown> });
    const entries = await ctx.db.collection('transactions').where('workspaceId', '==', id).get();
    for (const doc of entries.docs) sourceRows.push({ id: `transactions/${doc.id}`, data: doc.data() as Record<string, unknown> });
    const workspace = { ...(data as unknown as Workspace), id };
    workspaces.set(id, workspace);
    entityData.push({ workspace, transactions: entries.docs.map(d => ({ ...(d.data() as Transaction), id: d.id })) });
  }
  const reportingCurrency = resolveReportingCurrency(input, entityData);
  const currencies = entityData.map(e => e.workspace.currency || 'UNKNOWN');
  const { exchangeRates, fetched, missing } = await resolveConsolidationRates(input, reportingCurrency, currencies);
  const { report, closeStatus, effectiveDate } = verify(entityData, input, reportingCurrency, exchangeRates);
  const postDate = input.postDate || effectiveDate;
  const allTransactions = entityData.flatMap(entity => entity.transactions);
  validateConsolidationPostDate(postDate, report, allTransactions);

  // Load charts for every entity (for the elimination account + validation).
  const charts = new Map<string, ChartRow[]>();
  for (const id of entityWorkspaceIds) {
    const snap = await ctx.db.collection('chartAccounts').where('workspaceId', '==', id).get();
    for (const doc of snap.docs) sourceRows.push({ id: `chartAccounts/${doc.id}`, data: doc.data() as Record<string, unknown> });
    charts.set(id, snap.docs.map(d => ({ id: d.id, ...(d.data() as Record<string, unknown>) })));
  }

  const entries: PreparedElimination[] = [];
  const skipped: PostPrepared['skipped'] = [];
  const quarantined: PostPrepared['quarantined'] = [];
  const reversals = buildReversalIndex(allTransactions);

  // A source pair is eliminated once in each book. The index tracks reversed journals too, so a
  // reversed adjustment is not permanent proof of an active one and side disagreements are named.
  const priorEliminations = indexPriorEliminations(
    entityData.map(entity => ({ workspaceId: entity.workspace.id, transactions: entity.transactions })),
    effectiveDate,
  );

  for (const pair of report.pairs) {
    if (pair.status === 'unsupported_translation') {
      quarantined.push({ pairKey: pair.pairKey, reason: 'unsupported_translation: a rate is missing; the pair was not posted' });
      continue;
    }
    if (pair.status !== 'matched_balanced') {
      quarantined.push({ pairKey: pair.pairKey, reason: `${pair.status}: the pair does not balance; the pair was not posted` });
      continue;
    }
    if (!pair.eliminationLines.length) continue;
    const pairLines = pair.eliminationLines.filter(line => workspaces.has(line.workspaceId));
    const conflict = eliminationReconciliationConflict(pairLines.map(line => line.workspaceId), pair.pairKey, priorEliminations);
    if (conflict) {
      quarantined.push({ pairKey: pair.pairKey, reason: conflict });
      continue;
    }
    for (const line of pairLines) {
      const workspace = workspaces.get(line.workspaceId);
      if (!workspace) continue;
      let entryId = eliminationEntryId(pair.pairKey, line.workspaceId, effectiveDate);
      // Idempotency: an active elimination for this pair + as-of date is skipped, never doubled. A
      // reversed same-date journal does not block a corrected repost; use the next revision id.
      const existing = await ctx.db.collection('transactions').doc(entryId).get();
      if (existing.exists) {
        const existingData = existing.data() as Transaction;
        const existingReversed = isReversedAsOf({ id: entryId, reversalEventId: existingData.reversalEventId }, reversals, effectiveDate);
        if (!existingReversed) {
          skipped.push({ pairKey: pair.pairKey, workspaceId: line.workspaceId, reason: 'already_posted' });
          continue;
        }
        let chosenId = '';
        let blockedByActive = false;
        for (let attempt = 1; attempt <= 100; attempt += 1) {
          const candidateId = eliminationEntryId(`${pair.pairKey}:repost:${attempt}`, line.workspaceId, effectiveDate);
          const candidate = await ctx.db.collection('transactions').doc(candidateId).get();
          if (!candidate.exists) { chosenId = candidateId; break; }
          const candidateData = candidate.data() as Transaction;
          if (!isReversedAsOf({ id: candidateId, reversalEventId: candidateData.reversalEventId }, reversals, effectiveDate)) {
            skipped.push({ pairKey: pair.pairKey, workspaceId: line.workspaceId, reason: 'already_posted' });
            blockedByActive = true;
            break;
          }
        }
        if (!chosenId) {
          if (!blockedByActive) throw new CommandRefusal('Too many reversed elimination revisions exist for this pair; reconcile the books before posting again.', 409, 'CONFLICT');
          continue;
        }
        entryId = chosenId;
      }
      const prior = priorEliminationOf(priorEliminations, line.workspaceId, pair.pairKey);
      if (prior && !prior.reversed) {
        skipped.push({
          pairKey: pair.pairKey,
          workspaceId: line.workspaceId,
          reason: `already_eliminated:${prior.effectiveDate || prior.entryId}`,
        });
        continue;
      }
      const accounts = charts.get(line.workspaceId) || [];
      const contra = eliminationAccount(accounts, line.workspaceId, ctx.actor, line.accountId);
      const createAccount = !accounts.some(a => a.id === contra.id);
      if (createAccount) accounts.push(contra); // reuse one generated contra account for every pair in this book
      // Elimination journals post in the entity book's own home currency. Reporting-currency
      // translation lives in metadata, never in `baseAmountCents` (which reports read as the
      // book's home-currency amount and would otherwise corrupt the entity's balances).
      const nativeCcy = String(workspace.currency || line.currency || reportingCurrency).toUpperCase();
      const reportingAmount = typeof line.reportingAmountCents === 'number' ? line.reportingAmountCents : line.amountCents;
      const needsTranslation = nativeCcy !== reportingCurrency;
      const entry = eliminationJournalEntry({
        entryId,
        workspaceId: line.workspaceId,
        uid: ctx.actor,
        postDate,
        effectiveDate,
        currency: nativeCcy,
        reportingCurrency,
        reportingAmountCents: reportingAmount,
        exchangeRateToReporting: needsTranslation ? exchangeRates?.[nativeCcy] : 1,
        line,
        contra,
        pair,
        entityWorkspaceIds,
      });
      const accountsMap = new Map<string, { workspaceId?: string; name?: string }>([...accounts, contra].map(a => [a.id, { workspaceId: String(a.workspaceId || line.workspaceId), name: String(a.name || '') }]));
      const validated = await TransactionValidator.validateAndPrepare(entry, {
        db: ctx.db,
        workspaceId: line.workspaceId,
        user: { ...directoryAuthorityOf(ctx.user), uid: ctx.actor },
        wsData: workspace as unknown as Record<string, unknown>,
        accountsMap,
      });
      entries.push({ entryId, workspaceId: line.workspaceId, pairKey: pair.pairKey, workspace, account: contra, createAccount, entry: validated as unknown as Record<string, unknown> });
    }
  }

  return { sourceFingerprint: fingerprint(sourceRows), workspaceId: ctx.workspaceId, entityWorkspaceIds, report, closeStatus, effectiveDate, postDate, reportingCurrency, fetchedRates: fetched, missingRates: missing, exchangeRatesUsed: exchangeRates, entries, skipped, quarantined };
}

export interface PostEliminationsResult {
  report: PostPrepared['report'];
  closeStatus: PostPrepared['closeStatus'];
  effectiveDate: string;
  postDate: string;
  reportingCurrency: string;
  fetchedRates: string[];
  missingRates: string[];
  exchangeRatesUsed?: Record<string, number>;
  posted: Array<{ entryId: string; workspaceId: string; pairKey: string }>;
  skipped: PostPrepared['skipped'];
  quarantined: PostPrepared['quarantined'];
}

export const consolidationPostEliminationsCommand: CommandDefinition<typeof postInput, PostEliminationsResult, PostPrepared> = {
  name: 'consolidation.posteliminations',
  input: postInput,
  roles,
  allowPlatformAdmin: true,
  apiKeyScope: 'write:transactions',
  implicitIdempotency: true,
  authorizeInput: authorizeEntityBooks,
  async prepare(ctx, input) {
    return preparePost(ctx, input);
  },
  async handler(ctx, tx, input) {
    const prepared = ctx.prepared as PostPrepared;
    // Recheck access + locks inside the commit, then post every entry through the ledger door.
    for (const id of entityIdsOf(ctx.workspaceId, input)) {
      const data = id === ctx.workspaceId ? ctx.workspace : (await tx.get(ctx.db.collection('workspaces').doc(id))).data();
      assertEntityAccess(ctx.user, id, data);
    }
    // Firestore transactions require all reads before writes. Read every lock and deterministic entry
    // ref first, then perform the ledger and chart writes in a second pass.
    const locks = new Map<string, Record<string, unknown>>();
    for (const id of prepared.entityWorkspaceIds) {
      locks.set(id, (await tx.get(ctx.db.collection('workspaces').doc(id))).data() || {});
    }
    const generatedTransactionIds = new Set(prepared.entries.map(item => item.entryId));
    const generatedAccountIds = new Set(prepared.entries.filter(item => item.createAccount).map(item => item.account.id));
    const commitRows: Array<{ id: string; data: Record<string, unknown> }> = [...locks.entries()].map(([id, data]) => ({ id: `workspaces/${id}`, data }));
    for (const id of prepared.entityWorkspaceIds) {
      for (const collection of ['transactions', 'chartAccounts']) {
        const current = await tx.get(ctx.db.collection(collection).where('workspaceId', '==', id));
        for (const doc of current.docs) {
          if ((collection === 'transactions' && generatedTransactionIds.has(doc.id)) || (collection === 'chartAccounts' && generatedAccountIds.has(doc.id))) continue;
          commitRows.push({ id: `${collection}/${doc.id}`, data: doc.data() as Record<string, unknown> });
        }
      }
    }
    if (fingerprint(commitRows) !== prepared.sourceFingerprint) {
      throw new CommandRefusal('The books changed after this elimination preview. Run verification again before posting.', 409, 'CONFLICT');
    }
    const existing = new Set<string>();
    for (const item of prepared.entries) {
      const lock = postingLock(item.entry.date as string, locks.get(item.workspaceId), ctx.actor, worldValuesOfEntry(item.entry as never, locks.get(item.workspaceId) as never));
      if (lock) throw new CommandRefusal(lockMessage(item.entry.date as string, lock), 400, 'PERIOD_LOCKED');
      if ((await tx.get(ctx.db.collection('transactions').doc(item.entryId))).exists) existing.add(item.entryId);
    }
    const presentGeneratedAccounts = new Set<string>();
    for (const id of generatedAccountIds) {
      const ref = ctx.db.collection('chartAccounts').doc(id);
      const snapshot = await tx.get(ref);
      if (!snapshot.exists) continue;
      const data = snapshot.data() as Record<string, unknown>;
      const expected = prepared.entries.find(item => item.account.id === id)?.account;
      if (!expected || data.workspaceId !== expected.workspaceId || data.name !== expected.name) {
        throw new CommandRefusal('An elimination account ID is occupied by a different account; resolve it before posting.', 409, 'CONFLICT');
      }
      presentGeneratedAccounts.add(id);
    }
    const posted: PostEliminationsResult['posted'] = [];
    const skipped = prepared.skipped.slice();
    for (const item of prepared.entries) {
      if (existing.has(item.entryId)) {
        skipped.push({ pairKey: item.pairKey, workspaceId: item.workspaceId, reason: 'already_posted_during_commit' });
        continue; // raced with another post: skip, never double-post
      }
      if (item.createAccount && !presentGeneratedAccounts.has(item.account.id)) tx.create(ctx.db.collection('chartAccounts').doc(item.account.id), item.account);
      const ref = ctx.db.collection('transactions').doc(item.entryId);
      ledgerCreate(tx, ref, { ...item.entry, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      posted.push({ entryId: item.entryId, workspaceId: item.workspaceId, pairKey: item.pairKey });
    }
    return {
      report: prepared.report,
      closeStatus: prepared.closeStatus,
      effectiveDate: prepared.effectiveDate,
      postDate: prepared.postDate,
      reportingCurrency: prepared.reportingCurrency,
      fetchedRates: prepared.fetchedRates,
      missingRates: prepared.missingRates,
      exchangeRatesUsed: prepared.exchangeRatesUsed,
      posted,
      skipped,
      quarantined: prepared.quarantined,
    };
  },
  async preview(ctx, input) {
    const prepared = await preparePost(ctx, input);
    return {
      title: 'Post intercompany elimination entries',
      lines: [
        `${prepared.entries.length} elimination entr${prepared.entries.length === 1 ? 'y' : 'ies'} across ${prepared.entityWorkspaceIds.length} entit${prepared.entityWorkspaceIds.length === 1 ? 'y' : 'ies'} as of ${prepared.effectiveDate} (posting ${prepared.postDate})`,
        prepared.skipped.length ? `${prepared.skipped.length} already posted will be skipped` : 'Nothing already posted will be skipped',
        prepared.quarantined.length ? `${prepared.quarantined.length} pair(s) quarantined (unbalanced or untranslated) will not post` : 'No pair is quarantined',
        ...(prepared.fetchedRates.length ? [`Fetched rates for: ${prepared.fetchedRates.join(', ')}`] : []),
        ...(prepared.missingRates.length ? [`Rates still missing for: ${prepared.missingRates.join(', ')} — those pairs stay untranslated`] : []),
      ],
    };
  },
  audit(_input, result) {
    return {
      action: 'CONSOLIDATION_ELIMINATIONS_POSTED', entityType: 'consolidation', entityId: result.postDate,
      description: `Posted ${result.posted.length} elimination entries as of ${result.effectiveDate} (${result.quarantined.length} quarantined)`,
      details: { asOfDate: result.effectiveDate, postDate: result.postDate, reportingCurrency: result.reportingCurrency, posted: result.posted, skipped: result.skipped, quarantined: result.quarantined,
        ...(result.fetchedRates.length ? { fetchedRates: result.fetchedRates } : {}),
        ...(result.missingRates.length ? { missingRates: result.missingRates } : {}),
        ...(result.exchangeRatesUsed && Object.keys(result.exchangeRatesUsed).length ? { exchangeRatesUsed: result.exchangeRatesUsed } : {}) },
    };
  },
  risk: 'normal',
  describe: {
    sentence: 'Post the verified intercompany elimination lines as journal entries in each entity book; use it after consolidation.verify shows matched pairs, not to fix unbalanced or untranslated pairs.',
    example: { entityWorkspaceIds: ['ws_subsidiary'], asOfDate: '2026-10-31', reportingCurrency: 'USD', fetchRates: true },
    refusals: [
      { code: 'ROLE_REQUIRED', when: 'The caller cannot write in one of the requested books.', next: 'Ask for an appropriate role there or leave that book out.' },
      { code: 'WORKSPACE_SCOPE', when: 'A scoped key asks for more than its own book.', next: 'Use a person with access to all the books.' },
      { code: 'PERIOD_LOCKED', when: 'The posting date is closed in one of the books.', next: 'Choose an open postDate.' },
      { code: 'INVALID_INPUT', when: 'No entities were supplied or a date is invalid.', next: 'Supply the entities and check the dates.' },
    ],
  },
};

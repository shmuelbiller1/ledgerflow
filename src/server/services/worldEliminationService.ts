/**
 * #1319 Path B posted world eliminations.
 *
 * Inside ONE workspace, transactions may carry lines tagged with different values on the world axis
 * (`dimension.isWorld = true`). When such an entry holds reciprocal profit-and-loss lines (income in
 * one world and an equal expense in another), this service builds a balanced, deterministic
 * elimination journal in the same workspace. It is separate from `consolidation.posteliminations`
 * (Path A group books) and is not `balanceDimensionLines` self-balancing.
 *
 * The elimination journal is marked `consolidationOnly: true`, so the existing single `isPostable`
 * rule keeps it out of ordinary ledgers, trial balances, exports and standalone reports; factual
 * source entries and the report-level elimination stay the authority. Nothing is guessed: missing
 * counterpart or unbalanced P&L pairs are quarantined, never partially posted.
 */
import { createHash } from 'node:crypto';
import type { ChartAccount, Transaction, TransactionLine, Workspace } from '../../types';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { getLineDimension, linesWithOwnLabels } from '../../lib/dimensionUtils';
import { isIncomeAccount } from '../../lib/accountUtils';

export interface WorldAxis { id: string; name?: string }

export interface WorldEliminationPlanEntry {
  entryId: string;
  sourceTxId: string;
  sourceDate: string;
  worlds: string[];
  effectiveDate: string;
  postDate: string;
  amountCents: number;
  entry: Record<string, unknown>;
}

export interface WorldEliminationPlan {
  workspaceId: string;
  worldAxisId: string;
  worldAxisName?: string;
  asOfDate: string;
  postDate: string;
  entries: WorldEliminationPlanEntry[];
  skipped: Array<{ sourceTxId: string; reason: string }>;
  quarantined: Array<{ sourceTxId: string; reason: string }>;
  totalEliminatedCents: number;
  worlds: string[];
}

/** The workspace's world axis (the first `isWorld` dimension, preferring id `world`), or null. */
export function findWorldAxis(workspace: Pick<Workspace, 'dimensions'> | Record<string, unknown>): WorldAxis | null {
  const dims = Array.isArray((workspace as { dimensions?: unknown }).dimensions) ? (workspace as { dimensions: unknown[] }).dimensions : [];
  const worlds = dims.filter(d => d && typeof d === 'object' && (d as { isWorld?: unknown }).isWorld === true) as Array<Record<string, unknown>>;
  if (!worlds.length) return null;
  const preferred = worlds.find(d => String(d.id || '') === 'world') || worlds[0];
  return { id: String(preferred.id || ''), ...(typeof preferred.name === 'string' ? { name: preferred.name } : {}) };
}

/** Stable entry id for one workspace, source transaction and effective date. */
export function worldEliminationEntryId(workspaceId: string, sourceTxId: string, effectiveDate: string): string {
  const digest = createHash('sha256').update(`${workspaceId}\0${sourceTxId}\0${effectiveDate}`, 'utf8').digest('hex').slice(0, 24);
  return `welim_${digest}`;
}

function isRealIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isExpenseLine(account: ChartAccount | undefined, line: TransactionLine): boolean {
  if (account) {
    const type = String(account.type || '').toLowerCase();
    const category = String(account.category || '').toLowerCase();
    return type === 'expense' || type === 'cost_of_goods' || category === 'expense' || category === 'expenses' || category === 'cogs' || category === 'direct costs';
  }
  const c = String(line.category || '').toLowerCase();
  return c === 'expense' || c === 'cogs' || c === 'direct costs';
}

function isIncomeLine(account: ChartAccount | undefined, line: TransactionLine): boolean {
  if (isIncomeAccount(account)) return true;
  const c = String(line.category || '').toLowerCase();
  return !account && (c === 'income' || c === 'revenue' || c === 'sales');
}

function buildReversalIndex(transactions: readonly Transaction[]): { byId: Map<string, string>; byTarget: Map<string, string> } {
  const byId = new Map<string, string>();
  const byTarget = new Map<string, string>();
  for (const tx of transactions) {
    const meta = (tx.metadata || {}) as Record<string, unknown>;
    if (meta.isReversal !== true || typeof meta.reversesTxId !== 'string') continue;
    const day = String(tx.date || '').slice(0, 10);
    if (!day) continue;
    byId.set(tx.id, day);
    const prev = byTarget.get(meta.reversesTxId);
    if (!prev || day < prev) byTarget.set(meta.reversesTxId, day);
  }
  return { byId, byTarget };
}

function isReversedAsOf(tx: { id?: string; reversalEventId?: string }, reversals: { byId: Map<string, string>; byTarget: Map<string, string> }, asOfDate?: string): boolean {
  const reversalId = typeof tx.reversalEventId === 'string' ? tx.reversalEventId : '';
  const day = (reversalId ? reversals.byId.get(reversalId) : undefined) ?? (tx.id ? reversals.byTarget.get(tx.id) : undefined);
  if (day) return !asOfDate || day <= asOfDate;
  return Boolean(reversalId);
}

/** An elimination that was voided or reversed no longer stands in the way of a new one. */
const isGone = (entry: Transaction, id: string, reversals: Parameters<typeof isReversedAsOf>[1], asOfDate: string): boolean =>
  entry.status === 'void' || isReversedAsOf({ id, reversalEventId: entry.reversalEventId }, reversals, asOfDate);

function stableSnapshot(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSnapshot).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj).sort((a, b) => a.localeCompare(b)).map(k => `${JSON.stringify(k)}:${stableSnapshot(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

/** Canonical fingerprint of the inputs a plan was prepared from, rechecked at commit. */
export function worldEliminationSourceFingerprint(workspace: unknown, transactions: readonly Transaction[], accounts: readonly ChartAccount[]): string {
  const canonical = {
    workspace,
    transactions: [...transactions].map(t => ({ id: t.id, data: t })).sort((a, b) => a.id.localeCompare(b.id)),
    accounts: [...accounts].map(a => ({ id: a.id, data: a })).sort((a, b) => a.id.localeCompare(b.id)),
  };
  return createHash('sha256').update(stableSnapshot(canonical), 'utf8').digest('hex');
}

export interface BuildWorldEliminationPlanInput {
  workspaceId: string;
  workspace: Pick<Workspace, 'dimensions' | 'currency'> | Record<string, unknown>;
  transactions: readonly Transaction[];
  accounts: readonly ChartAccount[];
  asOfDate?: string;
  postDate?: string;
  uid: string;
}

/** Pure planning: find matched inter-world P&L entries and build balanced elimination journals. */
export function buildWorldEliminationPlan(input: BuildWorldEliminationPlanInput): WorldEliminationPlan {
  const axis = findWorldAxis(input.workspace as Record<string, unknown>);
  if (!axis) throw Object.assign(new Error('Add a world axis (dimension with isWorld: true) before posting Path B world eliminations.'), { status: 400, code: 'NO_WORLD_AXIS' });
  const asOfDate = input.asOfDate || new Date().toISOString().slice(0, 10);
  const postDate = input.postDate || asOfDate;
  if (!isRealIsoDate(asOfDate) || !isRealIsoDate(postDate)) {
    throw Object.assign(new Error('asOfDate and postDate must be real dates in YYYY-MM-DD format'), { status: 400, code: 'INVALID_INPUT' });
  }
  const accountsById = new Map<string, ChartAccount>(input.accounts.map(a => [a.id, a]));
  const reversals = buildReversalIndex(input.transactions);
  const txById = new Map(input.transactions.map(t => [t.id, t]));
  const entries: WorldEliminationPlanEntry[] = [];
  const skipped: WorldEliminationPlan['skipped'] = [];
  const quarantined: WorldEliminationPlan['quarantined'] = [];
  const worlds = new Set<string>();

  for (const tx of [...input.transactions].sort((a, b) => a.id.localeCompare(b.id))) {
    const meta = (tx.metadata || {}) as Record<string, unknown>;
    if (meta.isElimination === true || meta.consolidationOnly === true) continue;
    if (meta.isReversal === true || meta.reversesTxId) continue;
    const day = String(tx.date || '').slice(0, 10);
    if (day > asOfDate) continue;
    if (!isPostable(tx) || isReversedAsOf(tx, reversals, asOfDate)) continue;
    const lineWorlds = new Set<string>();
    for (const line of tx.lines || []) {
      const world = getLineDimension(line, tx, axis.id);
      if (world && world !== 'Unassigned') lineWorlds.add(world);
    }
    if (lineWorlds.size < 2) continue;
    const txWorlds = [...lineWorlds].sort((a, b) => a.localeCompare(b));
    const plLines: Array<{ line: TransactionLine; kind: 'income' | 'expense' }> = [];
    for (const line of linesWithOwnLabels(tx)) {
      const account = accountsById.get(line.accountId);
      if (isIncomeLine(account, line)) plLines.push({ line, kind: 'income' });
      else if (isExpenseLine(account, line)) plLines.push({ line, kind: 'expense' });
    }
    if (!plLines.length) {
      quarantined.push({ sourceTxId: tx.id, reason: 'no_interworld_profit_and_loss: only balance-sheet or unclassified lines cross worlds' });
      continue;
    }
    const incomeCents = plLines.filter(p => p.kind === 'income').reduce((s, p) => s + Math.trunc(Number(p.line.amountCents) || 0), 0);
    const expenseCents = plLines.filter(p => p.kind === 'expense').reduce((s, p) => s + Math.trunc(Number(p.line.amountCents) || 0), 0);
    if (Math.abs(incomeCents) === 0 || Math.abs(expenseCents) === 0 || incomeCents + expenseCents !== 0) {
      quarantined.push({ sourceTxId: tx.id, reason: `unbalanced_interworld_pl: income ${incomeCents} and expense ${expenseCents} do not cancel; the entry was not posted` });
      continue;
    }
    // Idempotency: deterministic id per source transaction and effective date. A reversed journal
    // does not block a corrected repost; use the next revision id.
    let entryId = worldEliminationEntryId(input.workspaceId, tx.id, asOfDate);
    const existing = txById.get(entryId);
    if (existing) {
      if (!isGone(existing, entryId, reversals, asOfDate)) {
        skipped.push({ sourceTxId: tx.id, reason: 'already_posted' });
        continue;
      }
      let chosen = '';
      for (let attempt = 1; attempt <= 100; attempt += 1) {
        const candidateId = worldEliminationEntryId(input.workspaceId, `${tx.id}:repost:${attempt}`, asOfDate);
        const candidate = txById.get(candidateId);
        if (!candidate) { chosen = candidateId; break; }
        if (!isGone(candidate, candidateId, reversals, asOfDate)) { skipped.push({ sourceTxId: tx.id, reason: 'already_posted' }); chosen = ''; break; }
      }
      if (!chosen) {
        if (!skipped.some(s => s.sourceTxId === tx.id)) quarantined.push({ sourceTxId: tx.id, reason: 'too_many_reversed_revisions: reconcile before reposting' });
        continue;
      }
      entryId = chosen;
    }
    const currency = String((input.workspace as { currency?: unknown }).currency || tx.currency || '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      quarantined.push({ sourceTxId: tx.id, reason: 'missing_currency: the workspace has no three-letter currency; not posted' });
      continue;
    }
    // the elimination is in the books' currency: it takes out what the source entry put into the books, at that entry's rate
    const eliminationLines = plLines.map(({ line }) => {
      const { debitCents: _d, creditCents: _c, exchangeRate: _r, baseAmountCents: _b, ...rest } = line;
      return {
        ...rest,
        accountName: line.accountName || accountsById.get(line.accountId)?.name,
        amountCents: -lineAmount(line, tx, currency),
        description: `World elimination: ${line.description || tx.description || tx.id}`,
      };
    });
    // each line is converted by itself, so a smallest unit a line can be left over: it goes on the largest one
    const sum = eliminationLines.reduce((s, l) => s + l.amountCents, 0);
    if (Math.abs(sum) > eliminationLines.length) {
      quarantined.push({ sourceTxId: tx.id, reason: `unbalanced_elimination: generated lines net ${sum} cents; not posted` });
      continue;
    }
    if (sum !== 0) {
      const largest = eliminationLines.reduce((best, l) => (Math.abs(l.amountCents) > Math.abs(best.amountCents) ? l : best), eliminationLines[0]);
      largest.amountCents -= sum;
    }
    const amountCents = eliminationLines.reduce((s, l) => s + Math.max(0, l.amountCents), 0);
    const entry: Record<string, unknown> = {
      id: entryId,
      uid: input.uid,
      workspaceId: input.workspaceId,
      date: postDate,
      description: `Path B world elimination: ${tx.description || tx.id}`,
      totalAmountCents: amountCents,
      currency,
      status: 'completed',
      type: 'actual',
      metadata: {
        isElimination: true,
        consolidationOnly: true,
        consolidationScope: 'world',
        isPathBElimination: true,
        worldAxisId: axis.id,
        eliminationWorlds: txWorlds,
        sourceTxId: tx.id,
        sourceDate: day,
        effectiveDate: asOfDate,
        postDate,
        eliminatedCents: amountCents,
        sourceTotalAmountCents: Math.abs(Number(tx.totalAmountCents) || 0),
        generatedBy: 'consolidation.postworldeliminations',
      },
      lines: eliminationLines,
    };
    entries.push({ entryId, sourceTxId: tx.id, sourceDate: day, worlds: txWorlds, effectiveDate: asOfDate, postDate, amountCents, entry });
    for (const w of txWorlds) worlds.add(w);
  }

  const totalEliminatedCents = entries.reduce((sum, e) => sum + e.amountCents, 0);
  return {
    workspaceId: input.workspaceId,
    worldAxisId: axis.id,
    ...(axis.name ? { worldAxisName: axis.name } : {}),
    asOfDate,
    postDate,
    entries,
    skipped,
    quarantined,
    totalEliminatedCents,
    worlds: [...worlds].sort((a, b) => a.localeCompare(b)),
  };
}

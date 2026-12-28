import { booksCurrency } from './bookCurrency';
import type { DimensionDefinition, Transaction, TransactionLine, Workspace } from '../types';
import { canonicalJson, sha256Hex } from './auditHashChain';
import { getLineDimension } from './dimensionUtils';
import { labelRole } from './labelRoles';
import { isPostable, lineAmount } from './txFilters';
import { clearingLine, halfId, otherHalfId } from '../areas/reports/domain/intercompanyDeal';
import { convertMinorUnits } from './currencyMinorUnits';

/**
 * Strategy 2 — Self-Balancing Dimensions, Cryptographic Bilateral Intercompany Identity,
 * Self-Proving Eliminations, and Multi-Entity Close Status.
 */

export interface ClearingAccountConfig {
  dueFromAccountId: string;
  dueFromAccountName?: string;
  dueToAccountId: string;
  dueToAccountName?: string;
}

export interface DimensionBalanceResult {
  lines: TransactionLine[];
  addedLines: TransactionLine[];
  balancedDimensions: string[];
  skippedUnlabelledDimensions: string[];
}

function setDimensionOnLine(line: TransactionLine, dimensionId: string, value: string): TransactionLine {
  const next: TransactionLine = {
    ...line,
    dimensions: { ...(line.dimensions || {}), [dimensionId]: value },
  };
  if (dimensionId === 'class') next.class = value;
  if (dimensionId === 'location') next.location = value;
  if (dimensionId === 'department') next.department = value;
  if (dimensionId === 'project') next.project = value;
  return next;
}

/** Splits `total` over `weights` in whole cents (largest remainder), so the parts always add up to `total`. */
function splitCents(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, w) => a + w, 0);
  if (sum === 0) return weights.map((_, i) => (i === weights.length - 1 ? total : 0));
  const exact = weights.map(w => (total * w) / sum);
  const parts = exact.map(x => Math.trunc(x));
  let rest = total - parts.reduce((a, p) => a + p, 0);
  const order = exact.map((x, i) => ({ i, frac: Math.abs(x - Math.trunc(x)) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; rest !== 0 && k < order.length; k++) {
    parts[order[k].i] += Math.sign(rest);
    rest -= Math.sign(rest);
  }
  return parts;
}

/**
 * Automatically generates balanced Due From / Due To clearing lines for every dimension marked
 * `role: 'self-balancing'` so each dimension value's sub-ledger nets to 0 cents.
 *
 * ARCH-4: all self-balancing dimensions are balanced together, on the combination of their values. Every
 * added line carries a value for each of them, so each combination, and therefore each value of each
 * dimension, nets to zero. When the entry carries home-currency amounts (`baseAmountCents`, a foreign-
 * currency entry), the added lines carry them too, chosen so every combination also nets to zero in the
 * home currency; the entry's own home-currency total is unchanged.
 *
 * Precondition: the input lines themselves sum to 0 cents (and to 0 in the home currency when it is
 * recorded), and every line carries a value for each self-balancing dimension. A dimension with an
 * unlabelled line is reported in `skippedUnlabelledDimensions` and left out, rather than guessing which
 * fund/entity owns it.
 */
export function balanceDimensionLines(
  tx: Pick<Transaction, 'lines' | 'projectId' | 'metadata'>,
  dimensions: readonly DimensionDefinition[] | undefined,
  clearing: ClearingAccountConfig,
): DimensionBalanceResult {
  const baseLines = (tx.lines || []).map(l => ({ ...l }));
  const cents = (l: TransactionLine) => Math.trunc(Number(l.amountCents) || 0);
  const totalNet = baseLines.reduce((sum, l) => sum + cents(l), 0);
  const empty = { lines: baseLines, addedLines: [], balancedDimensions: [], skippedUnlabelledDimensions: [] };
  if (totalNet !== 0 || !dimensions?.length) return empty;

  const pseudoTx = { ...tx, lines: baseLines } as Transaction;
  const valueOf = (line: TransactionLine, dimId: string) => {
    const val = getLineDimension(line, pseudoTx, dimId);
    return !val || val === 'Unassigned' ? null : val;
  };
  const skippedUnlabelledDimensions: string[] = [];
  const dims = dimensions.filter(d => d.id !== 'category' && labelRole(d) === 'self-balancing').filter(d => {
    if (baseLines.every(line => valueOf(line, d.id) !== null)) return true;
    skippedUnlabelledDimensions.push(d.id);
    return false;
  });
  if (dims.length === 0) return { ...empty, skippedUnlabelledDimensions };

  const withHome = baseLines.some(l => l.baseAmountCents !== undefined);
  const home = (l: TransactionLine) => Math.trunc(Number(l.baseAmountCents ?? l.amountCents) || 0);
  type Group = { values: string[]; net: number; homeNet: number };
  const groups = new Map<string, Group>();
  for (const line of baseLines) {
    const values = dims.map(d => valueOf(line, d.id) as string);
    const key = JSON.stringify(values);
    const g = groups.get(key) ?? { values, net: 0, homeNet: 0 };
    g.net += cents(line);
    g.homeNet += home(line);
    groups.set(key, g);
  }

  const label = (g: Group) => g.values.join(' / ');
  const dimName = dims.map(d => d.name).join(' + ');
  const tag = (line: TransactionLine, g: Group) => dims.reduce((l, d, i) => setDimensionOnLine(l, d.id, g.values[i]), line);
  const byLabel = (a: Group, b: Group) => label(a).localeCompare(label(b), 'en', { numeric: true });
  const debtors = [...groups.values()].filter(g => g.net > 0).sort(byLabel).map(g => ({ g, remaining: g.net }));
  const creditors = [...groups.values()].filter(g => g.net < 0).sort(byLabel).map(g => ({ g, remaining: -g.net }));

  const added: Array<{ line: TransactionLine; g: Group }> = [];
  let dIdx = 0;
  let cIdx = 0;
  while (dIdx < debtors.length && cIdx < creditors.length) {
    const debtor = debtors[dIdx];
    const creditor = creditors[cIdx];
    const transferCents = Math.min(debtor.remaining, creditor.remaining);
    // Credit Due To <creditor> inside <debtor>, debit Due From <debtor> inside <creditor>: both net to 0.
    added.push({ g: debtor.g, line: tag({
      accountId: clearing.dueToAccountId,
      accountName: clearing.dueToAccountName || `Due To ${label(creditor.g)}`,
      amountCents: -transferCents,
      description: `Auto-balance ${dimName}: ${label(debtor.g)} due to ${label(creditor.g)}`,
    }, debtor.g) });
    added.push({ g: creditor.g, line: tag({
      accountId: clearing.dueFromAccountId,
      accountName: clearing.dueFromAccountName || `Due From ${label(debtor.g)}`,
      amountCents: transferCents,
      description: `Auto-balance ${dimName}: ${label(creditor.g)} due from ${label(debtor.g)}`,
    }, creditor.g) });
    debtor.remaining -= transferCents;
    creditor.remaining -= transferCents;
    if (debtor.remaining === 0) dIdx += 1;
    if (creditor.remaining === 0) cIdx += 1;
  }

  if (withHome) {
    // Each combination's added lines take exactly what brings its home-currency net to zero, split by their
    // entry-currency size. A combination already at zero in the entry currency but not at home (rounding)
    // gets one home-currency-only clearing line. Every combination then nets to zero at home, and since the
    // originals did, the entry's home-currency total stays zero.
    for (const g of groups.values()) {
      const own = added.filter(a => a.g === g);
      if (own.length > 0) {
        const parts = splitCents(-g.homeNet, own.map(a => Math.abs(a.line.amountCents)));
        own.forEach((a, i) => { a.line.baseAmountCents = parts[i]; });
      } else if (g.homeNet !== 0) {
        added.push({ g, line: tag({
          accountId: g.homeNet > 0 ? clearing.dueToAccountId : clearing.dueFromAccountId,
          accountName: g.homeNet > 0 ? clearing.dueToAccountName : clearing.dueFromAccountName,
          amountCents: 0,
          baseAmountCents: -g.homeNet,
          description: `Auto-balance ${dimName}: ${label(g)} home-currency rounding`,
        }, g) });
      }
    }
  }

  const addedLines = added.map(a => a.line);
  return {
    lines: [...baseLines, ...addedLines],
    addedLines,
    balancedDimensions: dims.map(d => d.id),
    skippedUnlabelledDimensions,
  };
}

export interface BilateralIntercompanySpec {
  sourceWorkspaceId: string;
  targetWorkspaceId: string;
  sourceTxId: string;
  targetTxId: string;
  date: string;
  sourceAmountCents: number;
  targetAmountCents: number;
  sourceCurrency: string;
  targetCurrency: string;
}

/** Deterministic SHA-256 shared identity digest binding both sides of an intercompany transfer. */
export function computeIntercompanyIdentityHash(spec: BilateralIntercompanySpec): string {
  return sha256Hex(
    canonicalJson({
      v: 1,
      sourceWorkspaceId: spec.sourceWorkspaceId,
      targetWorkspaceId: spec.targetWorkspaceId,
      sourceTxId: spec.sourceTxId,
      targetTxId: spec.targetTxId,
      date: String(spec.date || '').slice(0, 10),
      sourceAmountCents: Math.trunc(spec.sourceAmountCents),
      targetAmountCents: Math.trunc(spec.targetAmountCents),
      // both sides' own currencies are part of what the two books agreed on: an unnamed one is
      // not a dollar, it is an incomplete spec
      sourceCurrency: spec.sourceCurrency,
      targetCurrency: spec.targetCurrency,
    }),
  );
}

export interface SelfProvingEliminationPair {
  pairKey: string;
  sharedIdentityHash: string | null;
  sourceWorkspaceId: string;
  targetWorkspaceId: string;
  sourceTxId: string;
  targetTxId: string | null;
  date: string;
  sourceCurrency?: string;
  targetCurrency?: string;
  reportingCurrency?: string;
  dueFromCents: number;
  dueToCents: number;
  discrepancyCents: number;
  status: 'matched_balanced' | 'unmatched_counterparty' | 'amount_mismatch' | 'unsupported_translation';
  eliminationLines: Array<{
    workspaceId: string;
    accountId: string;
    accountName: string;
    amountCents: number;
    currency?: string;
    reportingAmountCents?: number;
    memo: string;
  }>;
}

export interface SelfProvingEliminationReport {
  asOfDate: string;
  selfProving: boolean;
  totalEliminatedCents: number;
  totalDiscrepancyCents: number;
  matchedCount: number;
  discrepancyCount: number;
  untranslatedCount?: number;
  pairs: SelfProvingEliminationPair[];
}

export interface IntercompanyTranslationOptions {
  reportingCurrency?: string;
  /** Explicit units of `reportingCurrency` per 1 unit of source/target currency (e.g. `{ USD: 1, ILS: 0.27027027 }`). */
  exchangeRates?: Readonly<Record<string, number>>;
}

/**
 * Matches reciprocal intercompany entries across entity workspaces and proves whether all
 * Due From and Due To clearing lines cancel to zero (`selfProving === true`).
 * Cross-currency pairs are translated into `reportingCurrency` using an explicit `exchangeRates`
 * basis, or reported as `unsupported_translation` rather than subtracting incompatible minor units.
 */
export function buildSelfProvingEliminations(
  entityTransactions: ReadonlyArray<{ workspaceId: string; currency?: string; transactions: readonly Transaction[] }>,
  asOfDate = '9999-12-31',
  translation?: IntercompanyTranslationOptions,
): SelfProvingEliminationReport {
  const txById = new Map<string, { workspaceId: string; bucketCurrency?: string; tx: Transaction }>();
  const intercompanyTxs: Array<{ workspaceId: string; bucketCurrency?: string; tx: Transaction }> = [];
  const cutoff = String(asOfDate || '9999-12-31').slice(0, 10);

  // Resolve reversals by date before matching: a reversed leg is not live as of the cutoff. A
  // reversal dated after the cutoff leaves the original in force for historical reports.
  const reversalDateById = new Map<string, string>();
  const reversalDateByTarget = new Map<string, string>();
  for (const bucket of entityTransactions) {
    for (const tx of bucket.transactions) {
      const meta = (tx.metadata || {}) as Record<string, unknown>;
      if (meta.isReversal !== true || typeof meta.reversesTxId !== 'string') continue;
      const day = String(tx.date || '').slice(0, 10);
      if (!day) continue;
      reversalDateById.set(tx.id, day);
      const previous = reversalDateByTarget.get(meta.reversesTxId);
      if (!previous || day < previous) reversalDateByTarget.set(meta.reversesTxId, day);
    }
  }
  const reversedAsOf = (tx: Transaction): boolean => {
    const meta = (tx.metadata || {}) as Record<string, unknown>;
    if (meta.isReversal === true) return true;
    const reversalId = typeof tx.reversalEventId === 'string' ? tx.reversalEventId : '';
    const reversalDate = (reversalId ? reversalDateById.get(reversalId) : undefined) ?? reversalDateByTarget.get(tx.id);
    if (reversalDate) return reversalDate <= cutoff;
    return Boolean(reversalId);
  };

  for (const bucket of entityTransactions) {
    for (const tx of bucket.transactions) {
      if (!isPostable(tx)) continue;
      const day = String(tx.date || '').slice(0, 10);
      if (day && day > cutoff) continue;
      if (reversedAsOf(tx)) continue;
      txById.set(halfId(tx), { workspaceId: bucket.workspaceId, bucketCurrency: bucket.currency, tx });
      if (tx.metadata?.isIntercompany) {
        intercompanyTxs.push({ workspaceId: bucket.workspaceId, bucketCurrency: bucket.currency, tx });
      }
    }
  }

  const visited = new Set<string>();
  const pairs: SelfProvingEliminationPair[] = [];

  const clearingLineOf = (entry: { bucketCurrency?: string; tx: Transaction }): { accountId: string; accountName: string; amountCents: number } => {
    const { tx } = entry;
    const line = clearingLine(tx);
    return {
      accountId: String(line?.accountId || 'intercompany_clearing'),
      accountName: String(line?.accountName || 'Intercompany Clearing'),
      // The clearing line is read in the book's home currency (stored base amount, or converted
      // with the book's currency), never in an assumed USD default.
      amountCents: Math.trunc(line ? lineAmount(line, tx, entry.bucketCurrency) : 0),
    };
  };

  // The book's home currency is authoritative for clearing lines; the entry's own currency is the
  // fallback when a bucket has none; 'UNKNOWN' (never a dollar) when neither says, so the pair is
  // reported as unsupported_translation instead of subtracting foreign units.
  const currencyOf = (entry: { bucketCurrency?: string; tx: Transaction }): string =>
    String(entry.bucketCurrency || entry.tx.currency || 'UNKNOWN').trim().toUpperCase();

  const resolveRate = (ccy: string, repCcy: string): number | null => {
    if (ccy === repCcy) return 1;
    const raw = translation?.exchangeRates?.[ccy];
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null;
  };

  for (const item of intercompanyTxs) {
    if (visited.has(item.tx.id)) continue;
    const meta = (item.tx.metadata || {}) as Record<string, unknown>;
    const partnerId = otherHalfId(item.tx);
    const partner = partnerId ? txById.get(partnerId) : undefined;

    visited.add(item.tx.id);
    if (partner) visited.add(partner.tx.id);

    const aLine = clearingLineOf(item);
    const bLine = partner ? clearingLineOf(partner) : null;

    // Determine source (Due From > 0) vs target (Due To < 0)
    const isASource = aLine.amountCents >= 0;
    const sourceEntry = isASource ? item : partner;
    const targetEntry = isASource ? partner : item;
    const sourceCurrency = sourceEntry ? currencyOf(sourceEntry) : currencyOf(item);
    const targetCurrency = targetEntry ? currencyOf(targetEntry) : sourceCurrency;
    const reportingCurrency = String(translation?.reportingCurrency || sourceCurrency).trim().toUpperCase();

    const nativeDueFromCents = isASource ? aLine.amountCents : (bLine ? Math.max(0, bLine.amountCents) : 0);
    const nativeDueToCents = isASource ? (bLine ? bLine.amountCents : 0) : aLine.amountCents;

    let dueFromCents = nativeDueFromCents;
    let dueToCents = nativeDueToCents;
    let discrepancyCents = 0;
    let status: SelfProvingEliminationPair['status'] = 'matched_balanced';

    if (!partner) {
      // one half alone: what it holds, in the currency everything here is added up in
      const rate = resolveRate(sourceCurrency, reportingCurrency);
      status = rate === null ? 'unsupported_translation' : 'unmatched_counterparty';
      if (rate !== null) {
        dueFromCents = convertMinorUnits(nativeDueFromCents, rate, sourceCurrency, reportingCurrency);
        dueToCents = convertMinorUnits(nativeDueToCents, rate, sourceCurrency, reportingCurrency);
        discrepancyCents = dueFromCents + dueToCents;
      }
    } else if (sourceCurrency === targetCurrency && sourceCurrency === reportingCurrency) {
      discrepancyCents = nativeDueFromCents + nativeDueToCents;
      if (discrepancyCents !== 0) status = 'amount_mismatch';
    } else {
      const sourceRate = resolveRate(sourceCurrency, reportingCurrency);
      const targetRate = resolveRate(targetCurrency, reportingCurrency);
      if (sourceRate === null || targetRate === null) {
        status = 'unsupported_translation';
      } else {
        // Rates are per major unit; minor-unit exponents differ (JPY has 0 digits, KWD has 3),
        // so use the shared currency-aware converter instead of multiplying minor units directly.
        dueFromCents = convertMinorUnits(nativeDueFromCents, sourceRate, sourceCurrency, reportingCurrency);
        dueToCents = convertMinorUnits(nativeDueToCents, targetRate, targetCurrency, reportingCurrency);
        discrepancyCents = dueFromCents + dueToCents;
        if (discrepancyCents !== 0) status = 'amount_mismatch';
      }
    }

    const eliminationLines: SelfProvingEliminationPair['eliminationLines'] = [];
    if (partner && status === 'matched_balanced' && dueFromCents !== 0) {
      const itemCcy = currencyOf(item);
      const partnerCcy = currencyOf(partner);
      eliminationLines.push(
        {
          workspaceId: item.workspaceId,
          accountId: aLine.accountId,
          accountName: aLine.accountName,
          amountCents: -aLine.amountCents,
          currency: itemCcy,
          reportingAmountCents: isASource ? -dueFromCents : -dueToCents,
          memo: `Eliminate intercompany ${item.tx.id} ↔ ${partner.tx.id}`,
        },
        {
          workspaceId: partner.workspaceId,
          accountId: bLine!.accountId,
          accountName: bLine!.accountName,
          amountCents: -bLine!.amountCents,
          currency: partnerCcy,
          reportingAmountCents: isASource ? -dueToCents : -dueFromCents,
          memo: `Eliminate intercompany ${partner.tx.id} ↔ ${item.tx.id}`,
        },
      );
    }

    const sharedHash =
      typeof meta.sharedIdentityHash === 'string'
        ? meta.sharedIdentityHash
        : partner && typeof (partner.tx.metadata as Record<string, unknown> | undefined)?.sharedIdentityHash === 'string'
          ? String((partner.tx.metadata as Record<string, unknown>).sharedIdentityHash)
          : null;

    pairs.push({
      pairKey: partner ? [item.tx.id, partner.tx.id].sort((a, b) => a.localeCompare(b, 'en')).join(':') : item.tx.id,
      sharedIdentityHash: sharedHash,
      sourceWorkspaceId: isASource ? item.workspaceId : (partner?.workspaceId || String(meta.sourceWorkspaceId || '')),
      targetWorkspaceId: isASource ? (partner?.workspaceId || String(meta.targetWorkspaceId || '')) : item.workspaceId,
      sourceTxId: isASource ? item.tx.id : (partner?.tx.id || item.tx.id),
      targetTxId: isASource ? (partner?.tx.id || null) : item.tx.id,
      date: String(item.tx.date || '').slice(0, 10),
      sourceCurrency,
      targetCurrency,
      reportingCurrency,
      dueFromCents,
      dueToCents,
      discrepancyCents,
      status,
      eliminationLines,
    });
  }

  const matchedCount = pairs.filter(p => p.status === 'matched_balanced').length;
  const untranslatedCount = pairs.filter(p => p.status === 'unsupported_translation').length;
  const discrepancyCount = pairs.filter(p => p.status === 'unmatched_counterparty' || p.status === 'amount_mismatch').length;
  const totalEliminatedCents = pairs
    .filter(p => p.status === 'matched_balanced')
    .reduce((sum, p) => sum + Math.abs(p.dueFromCents), 0);
  const totalDiscrepancyCents = pairs
    .filter(p => p.status === 'unmatched_counterparty' || p.status === 'amount_mismatch')
    .reduce((sum, p) => sum + Math.abs(p.discrepancyCents), 0);

  return {
    asOfDate,
    selfProving: discrepancyCount === 0 && untranslatedCount === 0,
    totalEliminatedCents,
    totalDiscrepancyCents,
    matchedCount,
    discrepancyCount,
    untranslatedCount,
    pairs,
  };
}

export interface MultiEntityCloseRow {
  workspaceId: string;
  name: string;
  currency: string;
  lockDate: string | null;
  periodClosed: boolean;
  unreviewedCount: number;
  intercompanyDiscrepancyCents: number;
  untranslatedIntercompanyCount?: number;
  readyToConsolidate: boolean;
}

export function computeMultiEntityCloseStatus(
  entities: ReadonlyArray<{ workspace: Pick<Workspace, 'id' | 'name' | 'currency' | 'lockDate'>; transactions: readonly Transaction[] }>,
  periodEnd: string,
  translation?: IntercompanyTranslationOptions,
): MultiEntityCloseRow[] {
  const elim = buildSelfProvingEliminations(
    entities.map(e => ({ workspaceId: e.workspace.id, currency: e.workspace.currency, transactions: e.transactions })),
    periodEnd,
    translation,
  );

  return entities.map(({ workspace, transactions }) => {
    const lockDate = workspace.lockDate || null;
    const periodClosed = Boolean(lockDate && lockDate >= periodEnd);
    const unreviewedCount = transactions.filter(
      tx => (tx.status === 'pending' || tx.status === 'draft') && String(tx.date || '').slice(0, 10) <= periodEnd,
    ).length;
    const relatedPairs = elim.pairs.filter(
      p => p.sourceWorkspaceId === workspace.id || p.targetWorkspaceId === workspace.id,
    );
    const intercompanyDiscrepancyCents = relatedPairs
      .filter(p => p.status === 'unmatched_counterparty' || p.status === 'amount_mismatch')
      .reduce((sum, p) => sum + Math.abs(p.discrepancyCents), 0);
    const untranslatedIntercompanyCount = relatedPairs.filter(p => p.status === 'unsupported_translation').length;

    return {
      workspaceId: workspace.id,
      name: workspace.name || workspace.id,
      currency: booksCurrency(workspace),
      lockDate,
      periodClosed,
      unreviewedCount,
      intercompanyDiscrepancyCents,
      untranslatedIntercompanyCount,
      readyToConsolidate: unreviewedCount === 0 && intercompanyDiscrepancyCents === 0 && untranslatedIntercompanyCount === 0,
    };
  });
}

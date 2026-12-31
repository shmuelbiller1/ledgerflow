import { Transaction, TransactionLine } from '../types';
import { getLineDimension, isPathSubtreeMatch } from './dimensionUtils';
import { isPostable, lineAmount } from './txFilters';
import { booksWords } from '../locales/areas/books-words';

export interface WorldStatement {
  world: string;
  totalRevenueCents: number;
  totalExpenseCents: number;
  netIncomeCents: number;
  transactionCount: number;
}

export interface ConsolidatedLedgerSummary {
  worldStatements: WorldStatement[];
  eliminatedTransferCents: number;
  consolidatedRevenueCents: number;
  consolidatedExpenseCents: number;
  consolidatedNetIncomeCents: number;
}

export class IntercompanyEliminationEngine {
  /**
   * Filters transactions or lines for a specific single World sub-ledger.
   */
  static filterByWorld(
    transactions: Transaction[],
    worldTarget: string
  ): Transaction[] {
    if (!worldTarget || worldTarget.toLowerCase() === 'all' || worldTarget.toLowerCase() === 'consolidated') {
      return transactions;
    }

    return transactions
      .map(tx => {
        const matchingLines = (tx.lines || []).filter(line => {
          const worldVal = getLineDimension(line, tx, 'world');
          return isPathSubtreeMatch(worldVal, worldTarget);
        });

        if (matchingLines.length === 0) return null;
        return { ...tx, lines: matchingLines };
      })
      .filter((tx): tx is Transaction => tx !== null);
  }

  /**
   * Generates world statements per entity and eliminates intercompany transfers for consolidated totals.
   */
  static generateConsolidatedSummary(
    transactions: Transaction[],
    isIncomeLine: (l: TransactionLine) => boolean,
    isExpenseLine: (l: TransactionLine) => boolean,
    homeCurrency: string
  ): ConsolidatedLedgerSummary {
    // a company is one company however its name is spelled; it shows as first written
    const worldMap = new Map<string, { world: string; revenue: number; expense: number; txIds: Set<string> }>();
    // PR-058: only posted entries count; drafts, voids and forecasts are excluded.
    let intercompanyRevenueCents = 0;
    let intercompanyExpenseCents = 0;

    transactions.filter(isPostable).forEach(tx => {
      // Check if transaction is an intercompany transfer between different worlds
      const lineWorlds = new Set<string>();
      (tx.lines || []).forEach(line => {
        const w = getLineDimension(line, tx, 'world');
        if (w && w !== 'Unassigned') lineWorlds.add(w.toLowerCase().trim());
      });

      const isIntercompanyTx = tx.isIntercompany || lineWorlds.size > 1;

      (tx.lines || []).forEach(line => {
        const worldVal = getLineDimension(line, tx, 'world');
        const world = worldVal === 'Unassigned' ? booksWords.t('intercompanyElimination.defaultEntity') : worldVal.trim();
        const worldKey = world.normalize('NFC').toLowerCase();

        if (!worldMap.has(worldKey)) {
          worldMap.set(worldKey, { world, revenue: 0, expense: 0, txIds: new Set() });
        }
        const record = worldMap.get(worldKey)!;
        record.txIds.add(tx.id);

        // PR-058: signed home-currency amount by account role. Revenue/income lines are credits
        // (negative) -> negate; expenses/COGS are debits (positive). A credit note or reversal
        // reduces the right side instead of adding to it.
        const amt = lineAmount(line, tx, homeCurrency);
        if (isIncomeLine(line)) {
          record.revenue += -amt;
          // Eliminate only matched intercompany P&L: a sale booked as revenue in one world is an
          // expense in the other. Bank, AR and AP lines of a cash transfer are left alone.
          if (isIntercompanyTx) intercompanyRevenueCents += -amt;
        } else if (isExpenseLine(line)) {
          record.expense += amt;
          if (isIntercompanyTx) intercompanyExpenseCents += amt;
        }
      });
    });

    const worldStatements: WorldStatement[] = Array.from(worldMap.values()).map(data => ({
      world: data.world,
      totalRevenueCents: data.revenue,
      totalExpenseCents: data.expense,
      netIncomeCents: data.revenue - data.expense,
      transactionCount: data.txIds.size
    }));

    const rawRevenue = worldStatements.reduce((sum, w) => sum + w.totalRevenueCents, 0);
    const rawExpense = worldStatements.reduce((sum, w) => sum + w.totalExpenseCents, 0);

    // PR-058: eliminate only the matched intercompany P&L (revenue in one world = expense in the
    // other). The consolidated figures agree: net income is revenue minus expense after elimination.
    // A sale whose cost is not in these books has nothing to cancel, so it stays: only the part both sides carry goes.
    const sameSide = Math.sign(intercompanyRevenueCents) === Math.sign(intercompanyExpenseCents);
    const eliminatedTransferCents = sameSide
      ? Math.sign(intercompanyRevenueCents) * Math.min(Math.abs(intercompanyRevenueCents), Math.abs(intercompanyExpenseCents))
      : 0;
    const consolidatedRevenueCents = rawRevenue - eliminatedTransferCents;
    const consolidatedExpenseCents = rawExpense - eliminatedTransferCents;

    return {
      worldStatements,
      eliminatedTransferCents,
      consolidatedRevenueCents,
      consolidatedExpenseCents,
      consolidatedNetIncomeCents: consolidatedRevenueCents - consolidatedExpenseCents
    };
  }
}

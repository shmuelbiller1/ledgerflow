import { useMemo } from 'react';
import { Transaction, FilterCriteria, ChartAccount } from '../types';
import { LedgerEngine } from '../kernel/ledger/LedgerEngine';
import { isPostable, calculateFilteredTotals, runningBalances, baseAbsoluteTotal } from '../lib/txFilters';
import { useScenarioStore } from '../lib/scenarioStore';
import { useAuthStore } from '../stores/useAuthStore';
import { useSavedViewsStore } from '../stores/useSavedViewsStore';
import { addDays, addWeeks, addMonths, addYears, format } from 'date-fns';
import { parseLocalDate, resolveAccountName } from '../lib/utils';
import { TransactionQueryEngine } from '../lib/TransactionQueryEngine';
import { useLedgerCollections } from './useLedgerCollections';
import { entryLabel } from '../areas/reports/domain/entryLabels';
import { useValuesWithProjects } from '../areas/reports/ui/useLabelValues';
import { useEntryParties } from '../areas/reports/ui/useEntryParties';
import { resolveAccountRole } from '../lib/accountUtils';
import { lineLabelText } from '../lib/dimensionUtils';

export function useLedgerComputation(
  transactions: Transaction[] = [], 
  filterCriteria: FilterCriteria | null = null, 
  searchTerm: string = '', 
  accounts: ChartAccount[] = [],
  sortConfig?: { key: string, direction: 'asc' | 'desc' } | null
) {
  const user = useAuthStore(s => s.user);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const bookCurrency = workspace?.currency;
  const workspaceDimensions = workspace?.dimensions;
  const dimensionNodes = useValuesWithProjects(true);
  
  const scenarios = useScenarioStore(state => state.scenarios);
  const activeScenarioId = useScenarioStore(state => state.activeScenarioId);
  useLedgerCollections('scenarios');
  const activeScenario = Array.isArray(scenarios) ? scenarios.find(s => s.id === activeScenarioId) : null;

  const views = useSavedViewsStore(s => s.views);
  const activeViewId = useSavedViewsStore(s => s.activeViewId);
  const activeView = views.find(v => v.id === activeViewId);

  // Materialize Ghost Transactions into actual ledger entries for simulation
  const expandedTransactions = useMemo(() => {
    if (!activeScenario || !activeScenario.ghosts.length) return transactions;

    const materializedGhosts: Transaction[] = [];
    const horizonEndDate = addDays(new Date(), 365); // Simulate up to 1 year ahead
    const cachedCashAcc = accounts.find(a => resolveAccountRole(a) === 'cash') || accounts.find(a => a.type === 'asset') || { id: 'ghost-asset-offset', name: 'Simulated Cash Offset' };

    activeScenario.ghosts.filter(g => g.isActive).forEach(ghost => {
      let currentDate = parseLocalDate(ghost.date);
      
      const createGhost = (date: Date) => {
        const mainLineAmount = ghost.type === 'income' ? -ghost.amountCents : ghost.amountCents; // Neg for Credit (Income source), Pos for Debit (Expense dest)
        const offsetLineAmount = -mainLineAmount; // Pos for Debit (Cash increase), Neg for Credit (Cash decrease)

        return {
          id: `ghost-${ghost.id}-${format(date, 'yyyyMMdd')}`,
          uid: 'system',
          workspaceId: 'simulation',
          date: format(date, 'yyyy-MM-dd'),
          description: `[GHOST] ${ghost.description}`,
          totalAmountCents: Math.abs(ghost.amountCents || 0),
          ...(bookCurrency ? { currency: bookCurrency } : {}),
          status: 'pending',
          type: 'forecast',
          isCleared: false,
          project: 'Simulation',
          lines: [
            {
              accountId: 'ghost-acc',
              accountName: ghost.type === 'income' ? 'Simulated Income' : 'Simulated Expense',
              amountCents: mainLineAmount,
            },
            {
              accountId: cachedCashAcc.id,
              accountName: cachedCashAcc.name,
              amountCents: offsetLineAmount,
            }
          ],
          createdAt: new Date().toISOString(),
          metadata: { isGhost: true }
        } as Transaction;
      };

      if (ghost.frequency === 'once') {
        materializedGhosts.push(createGhost(currentDate));
      } else {
        // counted from the first day, so the 31st comes back after a shorter month
        const firstDate = currentDate;
        for (let step = 1; currentDate <= horizonEndDate; step += 1) {
          materializedGhosts.push(createGhost(currentDate));
          if (ghost.frequency === 'daily') currentDate = addDays(firstDate, step);
          else if (ghost.frequency === 'weekly') currentDate = addWeeks(firstDate, step);
          else if (ghost.frequency === 'monthly') currentDate = addMonths(firstDate, step);
          else if (ghost.frequency === 'quarterly') currentDate = addMonths(firstDate, step * 3);
          else if (ghost.frequency === 'yearly') currentDate = addYears(firstDate, step);
          else break;
        }
      }
    });

    return [...transactions, ...materializedGhosts];
  }, [transactions, activeScenario, accounts, bookCurrency]);

  // O(1) Lookup Maps for financial entities
  const accountMap = useMemo(() => new Set(accounts.map(a => a.id)), [accounts]);
  
  const sortsByProject = sortConfig?.key === 'project';
  const projectNames = useMemo(() => {
    const project = entryLabel('project', dimensionNodes);
    return new Map(sortsByProject ? expandedTransactions.map(tx => [tx, project.text(tx).toLowerCase()]) : []);
  }, [sortsByProject, expandedTransactions, dimensionNodes]);

  // Pre-sort expanded transactions. Done once per filter change.
  const sortedExpandedTransactions = useMemo(() => {
    // High-Stability sorting with tie-breakers for consistent rendering
    return [...expandedTransactions].sort((a, b) => {
      if (!a || !b) return 0;

      if (sortConfig) {
        let valA: string | number;
        let valB: string | number;

        switch (sortConfig.key) {
          case 'date': {
            valA = a.date;
            valB = b.date;
            break;
          }
          case 'amount': // in the base currency, so a €100 entry doesn't sort as $100
            // Until a workspace currency is loaded, leave amounts tied rather than sorting in guessed USD.
            valA = bookCurrency ? baseAbsoluteTotal(a, bookCurrency) : 0;
            valB = bookCurrency ? baseAbsoluteTotal(b, bookCurrency) : 0;
            break;
          case 'description':
            valA = (a.description || '').toLowerCase();
            valB = (b.description || '').toLowerCase();
            break;
          case 'category':
            valA = resolveAccountName(accounts, a.lines?.[0]?.accountId, a.lines?.[0]?.accountName).toLowerCase();
            valB = resolveAccountName(accounts, b.lines?.[0]?.accountId, b.lines?.[0]?.accountName).toLowerCase();
            break;
          case 'project':
            valA = projectNames.get(a) || '';
            valB = projectNames.get(b) || '';
            break;
          case 'class':
            // ARCH-2: by the name people read (a node id shown as its name)
            valA = ((a.lines?.[0] && lineLabelText(a.lines[0], 'class', dimensionNodes)) || '').toLowerCase();
            valB = ((b.lines?.[0] && lineLabelText(b.lines[0], 'class', dimensionNodes)) || '').toLowerCase();
            break;
          case 'type':
            valA = (a.type || '').toLowerCase();
            valB = (b.type || '').toLowerCase();
            break;
          case 'status':
            valA = (a.status || '').toLowerCase();
            valB = (b.status || '').toLowerCase();
            break;
          default:
            valA = (a as unknown as Record<string, string | number>)[sortConfig.key];
            valB = (b as unknown as Record<string, string | number>)[sortConfig.key];
        }

        if (valA < valB) return sortConfig.direction === 'asc' ? -1 : 1;
        if (valA > valB) return sortConfig.direction === 'asc' ? 1 : -1;
      }

      // Default fallback sorting
      if (a.date > b.date) return -1;
      if (a.date < b.date) return 1;
      
      const aTime = a.createdAt || a.id;
      const bTime = b.createdAt || b.id;
      if (aTime > bTime) return -1;
      if (aTime < bTime) return 1;
      return 0;
    });
  }, [expandedTransactions, sortConfig, bookCurrency, dimensionNodes, accounts, projectNames]);

  // Pre-normalize for speed
  const normalized = useMemo(() => LedgerEngine.normalize(sortedExpandedTransactions), [sortedExpandedTransactions]);

  const thresholds = useMemo(() => {
    if (normalized.length === 0) return { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } };
    
    const totalVolume = normalized.reduce((acc, t) => acc + t._normalized.absAmount, 0);
    const avg = totalVolume / (normalized.length || 1);
    
    const amounts = normalized.map(t => t._normalized.absAmount).sort((a, b) => b - a);
    return {
      avg,
      totalVolume,
      percentiles: {
        top10: amounts[Math.floor(amounts.length * 0.1)] || 0,
        top25: amounts[Math.floor(amounts.length * 0.25)] || 0,
        bottom10: amounts[Math.floor(amounts.length * 0.9)] || 0,
      }
    };
  }, [normalized]);

  // an invoice, a payment or a reversal names its customer by id only: a search has to follow it
  const parties = useEntryParties(transactions, Boolean(searchTerm.trim() || filterCriteria?.searchTerm?.trim() || activeView?.filter?.searchTerm));
  const smartFilteredTransactions = useMemo(() => {
    return TransactionQueryEngine.query({
      normalized,
      filterCriteria,
      searchTerm,
      accounts,
      activeView,
      dimensionNodes,
      dimensions: workspaceDimensions,
      thresholds,
      userUid: user?.uid,
      currency: bookCurrency,
      parties
    });
  }, [normalized, filterCriteria, searchTerm, accounts, activeView, dimensionNodes, workspaceDimensions, thresholds, user?.uid, bookCurrency, parties]);

  const chronologicalRunningBalances = useMemo(() => {
    // Chronologically compute historical running balance for every transaction to ensure mathematical stability.
    // Done once per transaction load, massively improving rendering & filtering performance for 50,000+ inputs.
    const chronologicalTxs = [...transactions].filter(isPostable).sort((a, b) => {
      if (a.date < b.date) return -1;
      if (a.date > b.date) return 1;
      const aTime = a.createdAt || a.id;
      const bTime = b.createdAt || b.id;
      if (aTime < bTime) return -1;
      if (aTime > bTime) return 1;
      return 0;
    });

    // signed like the amount column: money in adds, money out subtracts (it used to add every
    // entry's total, which is always positive)
    const accountById = new Map(accounts.map(a => [a.id, a]));
    return runningBalances(chronologicalTxs, accountById, bookCurrency);
  }, [transactions, accounts, bookCurrency]);

  const transactionsWithBalance = useMemo(() => {
    return smartFilteredTransactions.map(t => {
      const balance = chronologicalRunningBalances.get(t.id) ?? 0;
      return { ...t, balanceCents: balance };
    });
  }, [smartFilteredTransactions, chronologicalRunningBalances]);

  const stats = useMemo(() => {
    let discrepancies = 0;
    const conflicts = new Map<string, { type: string, message: string }>();
    
    for (const t of smartFilteredTransactions) {
      if (!isPostable(t)) continue;
      
      const auditErrors = LedgerEngine.auditTransaction(t, accountMap);
      if (auditErrors.length > 0) {
        discrepancies++;
        conflicts.set(t.id, { 
          type: 'audit_fail', 
          message: auditErrors.join('; ')
        });
      }
    }

    const { inflowCents, outflowCents, totalExposure } = calculateFilteredTotals(
      smartFilteredTransactions,
      accounts,
      bookCurrency, // CUR-1 (#1081): JPY/KWD books convert with their own minor units
    );

    return { 
      totalExposure, 
      count: smartFilteredTransactions.length, 
      inflowCents,
      outflowCents,
      discrepancies, 
      conflicts,
    };
  }, [smartFilteredTransactions, accounts, accountMap, bookCurrency]);

  return { smartFilteredTransactions, transactionsWithBalance, stats, conflicts: stats.conflicts };
}

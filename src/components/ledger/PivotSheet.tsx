import type { TransactionLine } from '../../types';
import { useState, useMemo, useCallback } from 'react';
import { Transaction } from '../../types';
import { isPostable, isTransactionInDateRange, lineAmount } from '../../lib/txFilters';
import { labelIn, labelKey } from '../../lib/canonicalLineDimensions';
import { labelTextMatches, levelsAbove } from '../../lib/labelSearch';
import { storedLineDimension, DEFAULT_WORKSPACE_DIMENSIONS } from '../../lib/dimensionUtils';
import { labelValueReader, lineAllocationParts } from '../../lib/labelShares';
import { accountKeys, labelTitles, valuesWithProjects } from '../../areas/reports/domain/labelTitles';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { payeeOfEntries } from '../../areas/reports/domain/partyOfEntry';
import { PivotSheetView } from './PivotSheetView';
import { deleteLayout, layoutScope, readLayouts, saveLayout, type CompareLayout } from '../../lib/compareLayouts';
import { statementsWords } from '../../locales/areas/statements';
import { useArea } from '../../locales/useArea';
interface PivotSheetProps {
  transactions: Transaction[];
  isEmbedded?: boolean;
}

type GroupBy = string; // Dynamic dimension ID or 'month' | 'payee'
type PivotMode = 'flat' | 'matrix';
/** An empty table whose keys may be any code a person typed, "constructor" too. */
const table = <T,>(): Record<string, T> => Object.create(null) as Record<string, T>;

export type PeriodFilter = 'all' | 'this_year' | 'last_year' | 'this_quarter' | 'this_month' | 'custom';

function usePivotSheetModel({ transactions, isEmbedded = false, homeCurrency }: PivotSheetProps & { homeCurrency: string }) {
  const words = useArea(statementsWords);
  const currentWorkspace = useAuthStore(s => s.getCurrentWorkspace());
  const accounts = useLedgerStore(s => s.accounts);
  const savedNodes = useLedgerStore(s => s.dimensionNodes);
  const projects = useLedgerStore(s => s.projects);
  const dimensionNodes = useMemo(() => valuesWithProjects(savedNodes || [], projects || []), [savedNodes, projects]);
  const customers = useLedgerStore(s => s.customers);
  const vendors = useLedgerStore(s => s.vendors);
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const payments = useLedgerStore(s => s.payments);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const vendorCredits = useLedgerStore(s => s.vendorCredits);
  useLedgerCollections('bills', 'creditNotes', 'customers', 'invoices', 'payments', 'vendorCredits', 'vendors');
  const payeeOf = useMemo(() => payeeOfEntries({ customers, vendors, invoices, bills, payments, creditNotes, vendorCredits }, transactions), [customers, vendors, invoices, bills, payments, creditNotes, vendorCredits, transactions]);
  const activeDimensions = useMemo(() => {
    const custom = currentWorkspace?.dimensions || DEFAULT_WORKSPACE_DIMENSIONS;
    const baseIds = custom.map(d => ({ id: d.id, name: d.name }));
    return [
      ...baseIds,
      { id: 'month', name: words('pivotSheet.month') },
      { id: 'payee', name: words('pivotSheet.payee') }
    ];
  }, [currentWorkspace, words]);

  const [pivotMode, setPivotMode] = useState<PivotMode>('flat');
  const [rowDim, setRowDim] = useState<GroupBy>('category');
  const [colDim, setColDim] = useState<GroupBy>('month');
  const [groupBy, setGroupBy] = useState<GroupBy>('category');
  // #1319 LAB-5: a value's figure takes in the values under it (units into the house); the totals count each line once
  const [withLevels, setWithLevels] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [period, setPeriod] = useState<PeriodFilter>('all');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  // EU-E8: layouts a person saved for Compare, per person and workspace (src/lib/compareLayouts.ts)
  const uid = useAuthStore(s => s.user?.uid || 'guest');
  const layoutWorkspace = currentWorkspace?.id ? layoutScope(uid, currentWorkspace.id) : '';
  const [layouts, setLayouts] = useState<CompareLayout[]>(() => (layoutWorkspace ? readLayouts(layoutWorkspace) : []));
  const saveCurrentLayout = (name: string): boolean => {
    if (!layoutWorkspace) return false;
    const next = saveLayout(layoutWorkspace, { name, pivotMode, rowDim, colDim, groupBy, period });
    if (next) setLayouts(next);
    return Boolean(next);
  };
  const applyLayout = (name: string) => {
    const layout = layouts.find(l => l.name === name);
    if (!layout) return;
    setPivotMode(layout.pivotMode); setRowDim(layout.rowDim); setColDim(layout.colDim); setGroupBy(layout.groupBy);
    setPeriod(layout.period as PeriodFilter);
  };
  const removeLayout = (name: string) => { if (!layoutWorkspace) return; const next = deleteLayout(layoutWorkspace, name); if (next) setLayouts(next); };
  const [drillDownTarget, setDrillDownTarget] = useState<PivotDrill | null>(null);

  const toggleGroup = (groupId: string) => {
    const newExpanded = new Set(expandedGroups);
    if (newExpanded.has(groupId)) {
      newExpanded.delete(groupId);
    } else {
      newExpanded.add(groupId);
    }
    setExpandedGroups(newExpanded);
  };

  // Compute active date boundaries
  const { startDate, endDate } = useMemo(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();

    if (period === 'this_year') {
      return { startDate: `${y}-01-01`, endDate: `${y}-12-31` };
    }
    if (period === 'last_year') {
      return { startDate: `${y - 1}-01-01`, endDate: `${y - 1}-12-31` };
    }
    if (period === 'this_month') {
      const lastDay = new Date(y, m + 1, 0).getDate();
      return { 
        startDate: `${y}-${String(m + 1).padStart(2, '0')}-01`, 
        endDate: `${y}-${String(m + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}` 
      };
    }
    if (period === 'this_quarter') {
      const qStartMonth = Math.floor(m / 3) * 3;
      const qEndMonth = qStartMonth + 2;
      const lastDay = new Date(y, qEndMonth + 1, 0).getDate();
      return {
        startDate: `${y}-${String(qStartMonth + 1).padStart(2, '0')}-01`,
        endDate: `${y}-${String(qEndMonth + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
      };
    }
    if (period === 'custom') {
      return { startDate: customStartDate, endDate: customEndDate };
    }
    return { startDate: '', endDate: '' };
  }, [period, customStartDate, customEndDate]);

  // Scoped & Postable transactions
  const scopedTransactions = useMemo(() => {
    return transactions.filter(t => {
      if (!isPostable(t)) return false;
      return isTransactionInDateRange(t, startDate || undefined, endDate || undefined);
    });
  }, [transactions, startDate, endDate]);

  // one row for a value, whichever way its lines name it; two values of one name stay two rows
  const readers = useMemo(() => new Map(activeDimensions.map(d => [d.id, labelValueReader(d.id, dimensionNodes)])), [activeDimensions, dimensionNodes]);
  const titleOf = useMemo(() => labelTitles(dimensionNodes), [dimensionNodes]);
  const categories = useMemo(() => new Set(dimensionNodes.filter(n => labelKey(n.dimensionId) === 'category').map(n => n.id)), [dimensionNodes]);
  const categoryOf = useMemo(() => labelValueReader('category', dimensionNodes), [dimensionNodes]);
  const accountRows = useMemo(() => accountKeys(accounts || []), [accounts]);
  // Helper code to map a Transaction/Line to a group key representation
  const getLineDimensionValue = useCallback((t: Transaction, line: TransactionLine, dim: GroupBy): string => {
    if (dim === 'payee') {
      return payeeOf(t) || statementsWords.t('pivotSheet.directEntry');
    }
    if (dim === 'month') {
      if (!t.date) return statementsWords.t('pivotSheet.unknownDate');
      return t.date.substring(0, 7); // ISO YYYY-MM
    }
    if (dim === 'account' || dim === 'accountId') {
      return accountRows.of(line?.accountId, line?.accountName || 'Unassigned');
    }

    const lineVal = line ? storedLineDimension(line, t, dim) : null;
    if (dim === 'category' && line) {
      // a line without a category of its own is in its account's row; where the label has a value of that name, both are in the value's
      const own = line.category || labelIn(line.dimensions, dim), row = accountRows.of(own ? undefined : line.accountId, lineVal || 'Unassigned');
      const value = categoryOf(own ? lineVal || '' : accountRows.title(row));
      return value && categories.has(value) ? value : row;
    }
    return lineVal && lineVal !== 'Unassigned' ? readers.get(dim)?.(lineVal) ?? lineVal : 'Unassigned';
  }, [accountRows, categories, categoryOf, readers, payeeOf]);

  const hasLevels = (pivotMode === 'flat' ? [groupBy] : [rowDim, colDim]).some(dim => dimensionNodes.some(n => n.dimensionId === dim && n.parentId));
  const addLevels = withLevels && hasLevels;
  /** the codes of the values above the one a line carries, nearest first; none for a month, a payee or a label without levels */
  const valuesAbove = useMemo(() => (addLevels ? levelsAbove(dimensionNodes) : () => []), [addLevels, dimensionNodes]);

  const formatDimensionDisplay = useCallback((dim: GroupBy, key: string): string => {
    if (dim === 'month' && /^\d{4}-\d{2}$/.test(key)) {
      const [year, month] = key.split('-');
      const d = new Date(Number(year), Number(month) - 1, 1);
      return d.toLocaleString('default', { month: 'short', year: 'numeric' });
    }
    if (dim === 'month' || dim === 'payee') return key;
    if (dim === 'category' && categories.has(key)) return titleOf(dim, key);
    if (key !== 'Unassigned' && (dim === 'category' || dim === 'account' || dim === 'accountId')) return accountRows.title(key);
    // the group is found by this word; only its name on the screen is translated
    return key === 'Unassigned' ? statementsWords.t('pivotSheetView.unassigned') : titleOf(dim, key);
  }, [titleOf, accountRows, categories]);

  // 1. FLAT MODE COMPILATION (Line-accurate Aggregation)
  const groupedData = useMemo(() => {
    const groups: Record<string, { total: number, items: Transaction[], amounts: Shares, lineCount: number, own: { total: number, lineCount: number } }> = table();

    scopedTransactions.forEach(t => {
      const linesToProcess = (t.lines && t.lines.length > 0) 
        ? t.lines 
        : [{ accountId: '', accountName: '', amountCents: t.totalAmountCents, description: t.description }];

      // ARCH-6: a line split across label values counts each share under its own value
      linesToProcess.flatMap(l => lineAllocationParts(l, [groupBy], lineAmount(l, t, homeCurrency))).forEach(line => {
        const key = getLineDimensionValue(t, line, groupBy);

        if (searchTerm && 
            ![key, ...valuesAbove(groupBy, key)].some(value => labelTextMatches(formatDimensionDisplay(groupBy, value), searchTerm)) &&
            !t.description.toLowerCase().includes(searchTerm.toLowerCase()) &&
            !payeeOf(t).toLowerCase().includes(searchTerm.toLowerCase())) {
          return;
        }

        const convertedCents = lineAmount(line, t, homeCurrency) || 0; // already in the base currency (L-153)

        for (const group of new Set([key, ...valuesAbove(groupBy, key)])) {
          if (!groups[group]) {
            groups[group] = { total: 0, items: [], amounts: new Map(), lineCount: 0, own: { total: 0, lineCount: 0 } };
          }
          groups[group].total += convertedCents;
          groups[group].lineCount += 1;
          if (group === key) { groups[group].own.total += convertedCents; groups[group].own.lineCount += 1; }
          addShare(groups[group].items, groups[group].amounts, t, convertedCents);
        }
      });
    });

    return Object.entries(groups).sort((a, b) => Math.abs(b[1].total) - Math.abs(a[1].total));
  }, [scopedTransactions, groupBy, searchTerm, getLineDimensionValue, formatDimensionDisplay, valuesAbove, homeCurrency, payeeOf]);

  // 2. CROSS-TAB MATRIX MODE COMPILATION
  const matrixData = useMemo(() => {
    if (pivotMode !== 'matrix') {
      return { rows: [], cols: [], cells: {}, cellItems: {}, cellAmounts: {}, rowTotals: {}, rowItems: {}, rowAmounts: {}, colTotals: {}, colItems: {}, colAmounts: {}, allItems: [], allAmounts: new Map() as Shares, grandTotal: 0 };
    }

    const cells: Record<string, Record<string, number>> = table();
    const cellItems: Record<string, Record<string, Transaction[]>> = table();
    const cellAmounts: Record<string, Record<string, Shares>> = table();
    const rowTotals: Record<string, number> = table();
    const rowItems: Record<string, Transaction[]> = table();
    const rowAmounts: Record<string, Shares> = table();
    const colTotals: Record<string, number> = table();
    const colItems: Record<string, Transaction[]> = table();
    const colAmounts: Record<string, Shares> = table();
    const allItems: Transaction[] = [];
    const allAmounts: Shares = new Map();
    let grandTotal = 0;

    const rowKeys = new Set<string>();
    const colKeys = new Set<string>();

    scopedTransactions.forEach(t => {
      const linesToProcess = (t.lines && t.lines.length > 0) 
        ? t.lines 
        : [{ accountId: '', accountName: '', amountCents: t.totalAmountCents, description: t.description }];

      linesToProcess.flatMap(l => lineAllocationParts(l, [rowDim, colDim], lineAmount(l, t, homeCurrency))).forEach(line => {
        const rKey = getLineDimensionValue(t, line, rowDim);
        const cKey = getLineDimensionValue(t, line, colDim);

        if (searchTerm && 
            !([[rowDim, rKey], [colDim, cKey]] as const).some(([dim, key]) => [key, ...valuesAbove(dim, key)].some(value => labelTextMatches(formatDimensionDisplay(dim, value), searchTerm))) &&
            !t.description.toLowerCase().includes(searchTerm.toLowerCase()) &&
            !payeeOf(t).toLowerCase().includes(searchTerm.toLowerCase())) {
          return;
        }

        const rowsOfLine = [...new Set([rKey, ...valuesAbove(rowDim, rKey)])];
        const colsOfLine = [...new Set([cKey, ...valuesAbove(colDim, cKey)])];
        const convertedCents = lineAmount(line, t, homeCurrency) || 0; // already in the base currency (L-153)

        for (const r of rowsOfLine) {
          rowKeys.add(r);
          for (const c of colsOfLine) {
            colKeys.add(c);
            if (!cells[r]) cells[r] = table();
            cells[r][c] = (cells[r][c] || 0) + convertedCents;
            if (!cellItems[r]) { cellItems[r] = table(); cellAmounts[r] = table(); }
            if (!cellItems[r][c]) { cellItems[r][c] = []; cellAmounts[r][c] = new Map(); }
            addShare(cellItems[r][c], cellAmounts[r][c], t, convertedCents);
          }
          // a line is in a row (or column) once, however many levels it has across
          rowTotals[r] = (rowTotals[r] || 0) + convertedCents;
          if (!rowItems[r]) { rowItems[r] = []; rowAmounts[r] = new Map(); }
          addShare(rowItems[r], rowAmounts[r], t, convertedCents);
        }
        for (const c of colsOfLine) {
          colTotals[c] = (colTotals[c] || 0) + convertedCents;
          if (!colItems[c]) { colItems[c] = []; colAmounts[c] = new Map(); }
          addShare(colItems[c], colAmounts[c], t, convertedCents);
        }

        addShare(allItems, allAmounts, t, convertedCents);
        grandTotal += convertedCents;
      });
    });

    const sortedRows = Array.from(rowKeys).sort((a, b) => Math.abs(rowTotals[b] || 0) - Math.abs(rowTotals[a] || 0));
    
    // Alphanumeric ISO sort (e.g. YYYY-MM is chronological in every locale)
    const shown = (key: string) => (colDim === 'month' ? key : formatDimensionDisplay(colDim, key));
    const sortedCols = Array.from(colKeys).sort((a, b) => shown(a).localeCompare(shown(b)));

    return {
      rows: sortedRows,
      cols: sortedCols,
      cells,
      cellItems, cellAmounts,
      rowTotals,
      rowItems, rowAmounts,
      colTotals,
      colItems, colAmounts,
      allItems, allAmounts,
      grandTotal
    };

  }, [scopedTransactions, pivotMode, rowDim, colDim, searchTerm, getLineDimensionValue, formatDimensionDisplay, valuesAbove, homeCurrency, payeeOf]);

  return { homeCurrency, layouts, saveCurrentLayout, applyLayout, removeLayout, transactions, isEmbedded, accounts, activeDimensions, pivotMode, setPivotMode, rowDim, setRowDim, colDim, setColDim, groupBy, setGroupBy, searchTerm, setSearchTerm, hasLevels, withLevels, setWithLevels, period, setPeriod, customStartDate, setCustomStartDate, customEndDate, setCustomEndDate, expandedGroups, drillDownTarget, setDrillDownTarget, toggleGroup, scopedTransactions, formatDimensionDisplay, groupedData, matrixData };
}

/** The entries behind one figure, and what each of them put into it: an entry can be spread over several figures. */
export interface PivotDrill { title: string; transactions: Transaction[]; amounts: Shares }
type Shares = Map<string, number>;

/** Counts one line of an entry into a figure's list; the entry is listed once. */
function addShare(items: Transaction[], shares: Shares, entry: Transaction, cents: number) {
  if (!shares.has(entry.id)) items.push(entry);
  shares.set(entry.id, (shares.get(entry.id) ?? 0) + cents);
}

export type PivotSheetModel = NonNullable<ReturnType<typeof usePivotSheetModel>>;

function CurrencyPivotSheet(props: Parameters<typeof usePivotSheetModel>[0]) {
  const model = usePivotSheetModel(props);
  return <PivotSheetView {...model} />;
}


export default function PivotSheet(props: PivotSheetProps) {
  const words = useArea(statementsWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const homeCurrency = bookCurrencyFrom(workspace);
  if (!homeCurrency) return <div role="alert">{words('pivotSheet.setWorkspaceCurrencyFirst')}</div>;
  return <CurrencyPivotSheet {...props} homeCurrency={homeCurrency} />;
}

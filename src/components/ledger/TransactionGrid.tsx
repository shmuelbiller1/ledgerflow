import { categoryLine, linesOnAccount, waitsForAccount, whatEntriesAreFor } from '../../areas/accounting/domain/accountForEntry';
import { useEntryOriginText } from '../../hooks/useEntryOriginText';
import { currentLabelColumns } from '../../lib/currentLabelColumns';
import { TransactionGridView } from './TransactionGridView';
import { currentIdentity, useAuthStore } from '../../stores/useAuthStore';
import { identityScope } from '../../lib/serverAction';

import React, { useId, useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { Transaction, FilterCriteria } from '../../types';

import { toast } from 'sonner';

import { emptyLabelColumns, gridTemplate, gridTracks, orderedGridTracks, transactionRowHeight } from '../../lib/transactionColumns';
import { gridFieldEditable, gridFieldLabel, gridFields, reconcileGridFocus, type GridFocus } from '../../lib/ledgerGridNav';
import { listStateFromParams, listStateToParams, replaceSearchParams } from '../../lib/listPermalink';
import { useTransactionColumnLayout } from '../../hooks/useTransactionColumnLayout';
import { resolveAccountName, formatCurrency, formatDate, getLocalDateISO } from '../../lib/utils';
import { csvMoneyIn, downloadCsv } from '../../lib/csvExport';
import { baseAbsoluteTotal, isCashAccount, isInflow, isPostable, lineAmount } from '../../lib/txFilters';
import { stateWord } from '../../lib/stateWord';

import { farFromUsual } from '../../lib/farFromUsual';
import { useOneAtATime } from '../../hooks/useOneAtATime';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useUIStore } from '../../stores/useUIStore';
import { useLedgerComputation } from '../../hooks/useLedgerComputation';
import { useKeptState } from '../../hooks/useKeptState';
import { useTransactionActions } from '../../hooks/useTransactionActions';
import { useCommandDispatcher } from '../../hooks/useSystemContext';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { MatchingEngine } from '../../lib/MatchingEngine';

import { useSavedViewsStore } from '../../stores/useSavedViewsStore';

import { useAutoRules } from '../../hooks/useAutoRules';
import { useRecordFocus } from '../../hooks/useRecordFocus';
import { useScopedRecord } from '../../hooks/useScopedRecord';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { VirtualRowProps } from './TransactionGridShared';
import { accountChoices, accountVolumes } from '../../areas/reports/domain/entryLabels';
import { useEntryLabels } from '../../areas/reports/ui/useEntryLabels';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
function useTransactionGridModel() {
  const words = useArea(ledgerWords);
  const bookCurrency = useBookCurrency();
  const formId = useId();
  useLedgerCollections('transactions');
  const transactionHealth = useScreenDataHealth(['transactions']);
  const transactions = useLedgerStore(s => s.transactions);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const activeFocus = useUIStore(s => s.focusRecord?.type === 'transaction' ? s.focusRecord.id : null);
  const truncated = useLedgerStore(s => s.truncatedCollections);
  const baseCurrency = useLedgerStore(s => s.baseCurrency);
  // search and date range can come from a shared link (?search=&from=&to=) and stay in the address (I-17)
  const [linkedList] = useState(() => listStateFromParams(new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search)));
  const [totalsView, setTotalsView] = useKeptState<'effective' | 'all'>('journal.totalsView', linkedList.totalsView ?? 'effective');
  const filterCriteria = useUIStore(s => s.filterCriteria);
  const { originText, label: enteredLabel } = useEntryOriginText();
  useEffect(() => {
    if (linkedList.from || linkedList.to) {
      const current = useUIStore.getState().filterCriteria || {};
      useUIStore.getState().setFilterCriteria({ ...current, startDate: linkedList.from, endDate: linkedList.to });
    }
  }, [linkedList]);
  const onFilterApplied = useCallback((c: FilterCriteria) => useUIStore.getState().setFilterCriteria(c), []);
  const { handleAction: onAction } = useCommandDispatcher();
  const txActions = useTransactionActions();
  const { updateEntity, deleteEntity } = useEntityOperations();
  // A viewer reads the ledger; every change (inline edit, new entry, bulk action, row action) is a writer's job.
  const canWrite = useCurrentRole() !== 'viewer';
  const onUpdate = useCallback((id: string, updates: Partial<Transaction>, original?: Transaction) => canWrite
    ? (txActions?.handleUpdateTransaction ? txActions.handleUpdateTransaction(id, updates, original) : updateEntity('transactions', id, updates))
    : Promise.resolve(false), [canWrite, txActions, updateEntity]);
  const onVoid = useCallback((id: string) => canWrite
    ? (txActions?.handleVoidTransaction ? txActions.handleVoidTransaction(id) : deleteEntity('transactions', id))
    : Promise.resolve(), [canWrite, txActions, deleteEntity]);
  const onNewEntry = () => { if (!canWrite) return; txActions.handleQuickAdd?.({}); onAction("quick-entry"); };
  const isProMode = useUIStore(s => s.isProMode);
  const isCompactMode = useUIStore(s => s.isCompactMode);
  const setProMode = useUIStore(s => s.setProMode);
  const setCompactMode = useUIStore(s => s.setCompactMode);

  const { saveRule } = useAutoRules();
  // "Create rule" from a row: future transactions with this description go to this row's account
  const onCreateRule = useCallback(async (tx: Transaction) => {
    if (!tx || !tx.description) return;
    // the account the entry was for: never its bank side, and none when it was for several
    const chart = useLedgerStore.getState().accounts, line = categoryLine(tx, chart);
    if (!line) {
      toast.error(waitsForAccount(tx, chart) ? ledgerWords.t('transactionGrid.pickAccountTransactionFirstRule') : ledgerWords.t('transactionGridShared.entryHasNoSingleCategory'));
      return;
    }
    const accountId = line.accountId, accountName = resolveAccountName(chart, accountId, line.accountName);
    const pattern = tx.description.trim();
    const saved = await saveRule({
      id: `rule_${Date.now()}_${tx.id.slice(-6)}`,
      uid: '',
      name: `Auto-categorize: ${pattern.slice(0, 30)}`,
      groupName: 'General',
      priority: 10,
      isActive: true,
      confidence: 1,
      isHardened: true,
      createdAt: new Date().toISOString(),
      condition: { descriptionContains: pattern },
      action: { targetNodeId: accountId },
    });
    if (saved) toast.success(ledgerWords.t('transactionGrid.ruleSaved', { pattern: pattern.slice(0, 25), accountName }));
  }, [saveRule]);
  const dateFormat = 'MMM dd, yyyy';
  // Defensive array checks
  const safeTransactions = useMemo(() => {
    const rows = Array.isArray(transactions) ? transactions : [];
    // While a link is open, stale rows retained from another book must not appear behind its dialog.
    return activeFocus ? rows.filter(t => t.workspaceId === workspaceId) : rows;
  }, [transactions, activeFocus, workspaceId]);

  const [searchTerm, setSearchTerm] = useState(linkedList.search);
  useEffect(() => {
    replaceSearchParams(listStateToParams({ search: searchTerm, from: filterCriteria?.startDate, to: filterCriteria?.endDate, totalsView }, new URLSearchParams(window.location.search)));
  }, [searchTerm, filterCriteria?.startDate, filterCriteria?.endDate, totalsView]);
  // leaving the list: its filters leave the address too
  useEffect(() => () => replaceSearchParams(listStateToParams({ search: '', totalsView: undefined }, new URLSearchParams(window.location.search))), []);
  const [viewMode, setViewMode] = useState<'grid' | 'pivot'>('grid');
  const [focusedCell, setFocusedCell] = useState<{ id: string, field: string, index: number } | null>(null);
  const [editingCell, setEditingCell] = useState<{ id: string, field: string } | null>(null);
  const [editingDetailsTx, setEditingDetailsTx] = useState<Transaction | null>(null);
  const [isReverseModeModal, setIsReverseModeModal] = useState(false);
  // A record link (#transactions/transaction/<id>, e.g. from Data Health) opens that entry once it has loaded
  const focusedTxId = useRecordFocus('transaction', { ready: false });
  const actor = useAuthStore(s => s.user?.uid || '');
  const guest = useAuthStore(s => s.isGuest && !s.user);
  const loadedWorkspace = useDataNeedsStore(s => s.loadedWorkspaceId);
  const transactionsLoaded = useDataNeedsStore(s => s.loaded.transactions);
  const current = !!workspaceId && loadedWorkspace === workspaceId && (guest || !!actor);
  const listedFocus = current && focusedTxId ? safeTransactions.find(t => t.id === focusedTxId && t.workspaceId === workspaceId) : undefined;
  const transactionListCapped = isCollectionCapped(truncated, 'transactions');
  const directFocus = useScopedRecord<Transaction>({ enabled: Boolean(focusedTxId && current && transactionsLoaded && transactionListCapped && !listedFocus),
    collection: 'transactions', id: focusedTxId || '', workspaceId, sessionKey: guest ? 'guest' : actor });
  const focusedTransaction = listedFocus || directFocus.record;
  const lockDate = useLedgerStore(state => state.lockDate);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const toggleSelectAll = () => {
    const rows = transactionsWithBalance;
    if (selectedIds.size === rows.length && rows.length > 0) setSelectedIds(new Set());
    else setSelectedIds(new Set(rows.map(r => r.id)));
  };
  useRef<HTMLInputElement>(null);

  const parsingQueue = useUIStore(s => s.parsingQueue);
  const setParsingQueue = useUIStore(s => s.setParsingQueue);
  const splittingTxId = useUIStore(s => s.splittingTxId);
  const setSplittingTxId = useUIStore(s => s.setSplittingTxId);
  const accounts = useLedgerStore(state => state.accounts);
  const projects = useLedgerStore(state => state.projects);
  const { handleParseReceipt, handleToggleFlag, handleDuplicateTransaction } = useTransactionActions();
  const [dragActive, setDragActive] = useState(false);
  const [sortConfig, setSortConfig] = useState<{ key: string, direction: 'asc' | 'desc' } | null>(null);

  const handleSort = (key: string) => {
    setSortConfig(current => {
      if (current?.key === key) {
        if (current.direction === 'asc') return { key, direction: 'desc' };
        return null;
      }
      return { key, direction: 'asc' };
    });
  };

  const splittingTransaction = useMemo(() =>
    splittingTxId ? safeTransactions.find(t => t.id === splittingTxId) : null
  , [splittingTxId, safeTransactions]);

  const activeViewId = useSavedViewsStore(s => s.activeViewId);
  const views = useSavedViewsStore(s => s.views);
  const activeView = views.find(v => v.id === activeViewId);

  // High-performance computation offloading
  const { smartFilteredTransactions, transactionsWithBalance, stats, effectiveStats, conflicts: deterministicConflicts } = useLedgerComputation(safeTransactions, filterCriteria, searchTerm, accounts, sortConfig);

  const anomalyMap = useMemo(() => { void words; return new Map(farFromUsual(safeTransactions, accounts, bookCurrency).map(a => [a.transactionId, a])); }, [words, safeTransactions, accounts, bookCurrency]);

  // High volume pre-computations
  // Debits minus credits over the listed entries: 0 when every entry balances. (It used to add up
  // the entries' totals, which are always positive, so it always said "imbalance".)
  const totalBalancedSum = useMemo(() => {
    let sum = 0;
    for (const t of transactionsWithBalance) {
      if (!isPostable(t)) continue;
      for (const l of t.lines || []) sum += lineAmount(l, t, baseCurrency);
    }
    return sum;
  }, [transactionsWithBalance, baseCurrency]);

  const selectedMetricsResult = useMemo(() => {
    if (selectedIds.size === 0) return { sum: 0, mean: 0 };
    let sum = 0;
    let count = 0;
    const filtered = transactionsWithBalance.filter(isPostable);
    const len = filtered.length;
    for (let i = 0; i < len; i++) {
      const t = filtered[i];
      if (selectedIds.has(t.id)) {
        sum += baseAbsoluteTotal(t, baseCurrency);
        count++;
      }
    }
    return { sum, mean: count > 0 ? sum / count : 0 };
  }, [selectedIds, transactionsWithBalance, baseCurrency]);

  const [activeFilterColumn, setActiveFilterColumn] = useState<string | null>(null);
  const [columnSearchTerms, setColumnSearchTerms] = useState<Record<string, string>>({});
  const { layout: columnLayout, hiddenColumns, toggleColumnVisibility, setColumnWidth, moveColumn, resetColumnLayout } = useTransactionColumnLayout();
  const show = (column: string) => !hiddenColumns.has(column);

  const entryLabels = useEntryLabels();
  // every line counts, not only the first: an entry shows under each account and each value it carries
  const columnFilterValues = useMemo(() => {
    const listed = safeTransactions.filter(isPostable);
    return {
      category: accountChoices(listed, accounts || []), project: entryLabels.project.choices(listed),
      class: entryLabels.class.choices(listed), location: entryLabels.location.choices(listed),
    };
  }, [safeTransactions, accounts, entryLabels]);

  const toggleColumnFilter = (column: string, value: string) => {
    const keyMap: Record<string, 'selectedCategories' | 'selectedProjects' | 'selectedClasses' | 'selectedLocations' | 'selectedStatuses'> = {
      category: 'selectedCategories',
      project: 'selectedProjects',
      class: 'selectedClasses',
      location: 'selectedLocations',
      status: 'selectedStatuses'
    };
    const key = keyMap[column];
    if (!key) return;
    const current = filterCriteria?.[key] || [];
    const next = current.includes(value)
      ? current.filter((v: string) => v !== value)
      : [...current, value];

    onFilterApplied({ ...filterCriteria, [key]: next });
  };

  const _searchInterpretation = useMemo(() => {
    if (!searchTerm.trim()) return null;
    const lowerSearch = searchTerm.toLowerCase().trim();
    const interpretation = [];

    if (lowerSearch.match(/(greater than|more than|over|above|less than|under|below|at least|at most|around|about|approx|approximately)\s*(\d+(\.\d+)?)/) || lowerSearch.match(/([><=])\s*(\d+(\.\d+)?)/)) {
       interpretation.push('Quantities');
    }
    if (lowerSearch.match(/between\s*(\d+(\.\d+)?)\s*and\s*(\d+(\.\d+)?)/)) {
       interpretation.push('Range Scan');
    }
    if (lowerSearch.match(/\b(top|bottom)\s*(10|25|50)\s*%?\b/)) {
       interpretation.push('Statistical Slice');
    }
    if (lowerSearch.match(/\b(above|below)\s+average\b/)) {
       interpretation.push('Anomaly Detection');
    }
    if (lowerSearch.match(/(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/)) {
       interpretation.push('Months');
    }
    if (lowerSearch.match(/\b(20\d{2})\b/)) interpretation.push('Year Filter');
    if (lowerSearch.match(/\b(last month|this month|last week|this week|yesterday|today|last year|this year|last 7 days|last 30 days|ytd)\b/)) interpretation.push('Relative Time');
    if (lowerSearch.match(/\b(q[1-4])\b/)) interpretation.push('Quarterly Review');
    if (lowerSearch.match(/(category|type|account):\s*([a-zA-Z\s]+)/)) interpretation.push('Classification Scoping');
    if (lowerSearch.match(/starts\s+with\s+|ends\s+with\s+|contains\s+/)) interpretation.push('Text Pattern');
    if (lowerSearch.match(/\b(error|mismatch|conflict|audit|review|unbalanced)\b/)) interpretation.push('Integrity Mapping');

    return interpretation.length > 0 ? interpretation.join(' • ') : words('transactionGrid.keywordSearch');
  }, [searchTerm, words]);

  const [isMobileGrid, setIsMobileGrid] = useState(false);
  const [isTabletGrid, setIsTabletGrid] = useState(false);

  useEffect(() => {
    const handleResize = () => {
      setIsMobileGrid(window.innerWidth < 768);
      setIsTabletGrid(window.innerWidth >= 768 && window.innerWidth < 1024);
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // compact/Pro rows keep 44px so the shared .input-field inline editors fit inside virtualized rows
  const rowHeight = transactionRowHeight(isCompactMode, isProMode);
  // one width per cell the rows draw (desktop rows also have a running balance and actions)
  const emptyColumns = useMemo(() => emptyLabelColumns(transactionsWithBalance, columnLayout.own), [transactionsWithBalance, columnLayout.own]);
  const gridCols = gridTemplate({ mobile: isMobileGrid, tablet: isTabletGrid, compact: isProMode || isCompactMode }, hiddenColumns, columnLayout, emptyColumns);

  const trackLayout = { mobile: isMobileGrid, tablet: isTabletGrid, compact: isProMode || isCompactMode };
  const naturalColumnOrder = gridTracks(trackLayout, hiddenColumns, columnLayout.own).map(([id]) => id);
  const columnOrder = orderedGridTracks(trackLayout, hiddenColumns, columnLayout).map(([id]) => id);
  const navigationKey = columnOrder.filter(id => ['date', 'description', 'category', 'project', 'amount', 'status'].includes(id)).join(',');

  // Keyboard navigation (#104). The keys are handled by the focusable grid region in
  // TransactionGridKeyboardRegion; this model owns the highlight and keeps it honest when the
  // visible rows change. The old window listener prevented Tab everywhere and pointed the highlight
  // at rows the virtualized list had not drawn.
  const navigationFields = useMemo(() => gridFields(navigationKey), [navigationKey]);
  // A filter, a sort or a deletion changes the visible rows: keep the highlight on its record (its
  // index follows a sort) or drop it, never leave it pointing at a row that is no longer there.
  const [lastRows, setLastRows] = useState(transactionsWithBalance);
  if (lastRows !== transactionsWithBalance) {
    setLastRows(transactionsWithBalance);
    setFocusedCell(current => reconcileGridFocus(current, transactionsWithBalance));
  }
  const onGridFocusChange = useCallback((next: GridFocus | null) => setFocusedCell(next), []);
  const onGridEdit = useCallback((target: GridFocus) => {
    if (canWrite && gridFieldEditable(target.field, { mobile: isMobileGrid, tablet: isTabletGrid })) setEditingCell({ id: target.id, field: target.field });
  }, [canWrite, isMobileGrid, isTabletGrid]);
  const gridAnnouncement = useMemo(() => {
    if (!focusedCell) return '';
    const index = transactionsWithBalance.findIndex(t => t.id === focusedCell.id);
    if (index === -1) return '';
    const tx = transactionsWithBalance[index];
    // The column is named the way the screen names it (a screen reader must not say "amountCents"),
    // and it comes first: the row's facts are the same whichever cell is highlighted.
    const column = gridFieldLabel(focusedCell.field);
    return words('transactionGrid.rowColumn', { index: index + 1, count: transactionsWithBalance.length, column, date: formatDate(tx.date), description: tx.description, amount: formatCurrency(baseAbsoluteTotal(tx, baseCurrency), baseCurrency) });
  }, [focusedCell, transactionsWithBalance, baseCurrency, words]);

  const toggleSelection = useCallback((id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const onProjectClick = useCallback((projectName: string) => onFilterApplied({ ...filterCriteria, project: projectName }), [filterCriteria, onFilterApplied]);

  const pivotData = useMemo(() => accountVolumes(smartFilteredTransactions.filter(isPostable), accounts, baseCurrency), [smartFilteredTransactions, accounts, baseCurrency]);

  const selectedTransactions = useMemo(() =>
    transactions.filter(t => selectedIds.has(t.id)),
    [transactions, selectedIds]
  );

  // amounts signed like the list: money in positive, money out negative (E-26), in the books' currency: a stored total
  // is in it for most entries and in the entry's own for older ones, so it is worked out from the lines
  const signedCents = (t: Transaction) => (isInflow(t, accounts) ? 1 : -1) * baseAbsoluteTotal(t, baseCurrency);

  const handleExportCSV = () => {
    const labelCols = currentLabelColumns();
    downloadCsv(`ledger_export_${getLocalDateISO()}.csv`,
      ['Date', 'Description', 'Category', 'Project', 'Amount', 'Currency', 'Status', enteredLabel, ...labelCols.headers],
      transactionsWithBalance.map(t => [t.date, t.description, whatEntriesAreFor(accounts).text(t), entryLabels.project.text(t) || 'General', csvMoneyIn(baseCurrency)(signedCents(t)), baseCurrency || '', stateWord(t.status), originText(t), ...labelCols.cells(t)]));
    toast.success(words('transactionGrid.transactionsExported'));
  };

  // PREV-1 (ISS-A rule): one bulk action at a time; its buttons are disabled while it saves
  const { busy: bulkBusy, run: oneBulkAtATime } = useOneAtATime();

  const handleBulkUpdate = useCallback((updates: Partial<Transaction>) => oneBulkAtATime(async () => {
    if (!canWrite) return;
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (txActions?.handleBulkUpdate) {
      await txActions.handleBulkUpdate(ids, updates);
    } else {
      const results = await Promise.all(ids.map(id => Promise.resolve(onUpdate?.(id, updates)).then(r => r !== false, () => false)));
      const saved = results.filter(Boolean).length;
      if (saved === ids.length) toast.success(saved === 1 ? words('transactionGrid.updated1Entry') : words('transactionGrid.updatedEntries', { saved }));
      else toast.error(words('transactionGrid.entriesWereUpdatedWereNot', { saved, count: ids.length, count2: ids.length - saved }));
    }
    setSelectedIds(new Set());
  }), [canWrite, selectedIds, txActions, onUpdate, oneBulkAtATime, words]);

  const handleBulkSweep = useCallback(() => oneBulkAtATime(async () => {
    if (!canWrite) return;
    const loaderId = toast.loading(ledgerWords.t('transactionGrid.initializingRuleTelemetryBulkResolution'));

    // Defer the heavy engine boot sequence to a task so UI repaints the toast first
    await new Promise(r => setTimeout(r, 50));

    const state = useLedgerStore.getState();
    const rules = state.autoRules;
    const accounts = state.accounts;
    const engine = new MatchingEngine(rules, state.analyticalPatternCache, undefined, state.matchingThreshold, transactionsWithBalance, state.dimensionNodes, accounts);

    // #108: the books may change while suggestions are computed; only confirmed saves are counted
    const scope = identityScope(currentIdentity, () => useAuthStore.getState().currentWorkspaceId);
    const suggestions = await engine.suggestCategoriesAsync(transactionsWithBalance, Math.round);
    if (!scope.isCurrent()) { toast.dismiss(loaderId); return; }

    const planned: Array<{ id: string; lines: Transaction['lines'] }> = [];

    // O(1) Pre-computing Maps to avoid O(N * M) performance drop during Bulk Sweep
    const txMap = new Map(transactionsWithBalance.map(t => [t.id, t]));
    const accountNameMap = new Map(accounts.map(a => [a.name, a]));

    suggestions.forEach((suggestion, id) => {
      const tx = txMap.get(id);
      const targetAcc = accountNameMap.get(suggestion.accountName);

      if (tx && targetAcc && (!tx.lines?.length || waitsForAccount(tx, accounts))) {
        const bankAcc = accounts.find(a => isCashAccount(a)) || accounts[0];
        // the account goes on the side that waits for one, wherever it stands; where that is not clear the entry stays as it is
        const updatedLines = tx.lines && tx.lines.length >= 2 ? linesOnAccount(tx, targetAcc, accounts)?.map((line, at) => (
          suggestion.dimensions && line.accountId !== tx.lines[at].accountId ? { ...line, dimensions: suggestion.dimensions } : line)) : [
          { accountId: targetAcc.id, accountName: targetAcc.name, amountCents: Math.abs(tx.totalAmountCents), dimensions: suggestion.dimensions || undefined },
          { accountId: bankAcc?.id || accounts[0]?.id || '', accountName: bankAcc?.name || 'Main Checking', amountCents: -Math.abs(tx.totalAmountCents) }
        ];
        if (updatedLines) planned.push({ id, lines: updatedLines as Transaction['lines'] });
      }
    });

    const results = await Promise.all(planned.map(p => Promise.resolve(onUpdate?.(p.id, { lines: p.lines })).then(r => r !== false, () => false)));
    const count = results.filter(Boolean).length;
    const failed = planned.length - count;
    if (failed > 0) {
      toast.error(ledgerWords.t('transactionGrid.entriesWereCategorizedWereNot', { count, count2: planned.length, failed }), { id: loaderId });
    } else if (count > 0) {
      toast.success(count === 1 ? ledgerWords.t('transactionGrid.categorized1Entry') : ledgerWords.t('transactionGrid.categorizedEntries', { count }), { id: loaderId });
    } else {
      toast.info(ledgerWords.t('transactionGrid.noAutoResolvablePatternsFound'), { id: loaderId });
    }
  }), [canWrite, transactionsWithBalance, onUpdate, oneBulkAtATime]);

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") setDragActive(true);
    else if (e.type === "dragleave") setDragActive(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);

    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      const files = Array.from(e.dataTransfer.files);
      // Processing queue will show up via UI store updates
      files.forEach(file => {
        handleParseReceipt(file);
      });
      toast.info(words('transactionGrid.processingReceipts', { count: files.length }));
    }
  };

  const itemData = useMemo(() => ({
    transactions: transactionsWithBalance,
    selectedIds,
    focusedCell,
    editingCell,
    anomalyMap,
    deterministicConflicts,
    onToggleSelection: toggleSelection,
    onVoid,
    onUpdate: canWrite ? onUpdate : undefined,
    onCreateRule: canWrite ? onCreateRule : () => {},
    onProjectClick,
    projectLabel: entryLabels.project,
    setSplittingTxId: canWrite ? setSplittingTxId : () => {},
    setFocusedCell,
    setEditingCell: canWrite ? setEditingCell : () => {},
    isProMode,
    isCompactMode,
    isMobileGrid,
    isTabletGrid,
    onToggleFlag: canWrite ? handleToggleFlag : () => {},
    onEditDetails: canWrite ? (tx: Transaction) => {
      setEditingDetailsTx(tx);
      setIsReverseModeModal(false);
    } : undefined,
    onReverseAndCorrect: canWrite ? (tx: Transaction) => {
      setEditingDetailsTx(tx);
      setIsReverseModeModal(true);
    } : undefined,
    dateFormat,
    formatCurrency,
    gridCols,
    hiddenColumns,
    columnLayout,
    searchTerm,
    onDuplicate: canWrite ? handleDuplicateTransaction : () => {}
  }), [
    transactionsWithBalance,
    selectedIds,
    focusedCell,
    editingCell,
    anomalyMap,
    deterministicConflicts,
    searchTerm,
    canWrite,
    toggleSelection,
    onVoid,
    onUpdate,
    onCreateRule,
    onProjectClick,
    entryLabels,
    setSplittingTxId,
    setFocusedCell,
    setEditingCell,
    isProMode,
    isCompactMode,
    isMobileGrid,
    isTabletGrid,
    handleToggleFlag,
    dateFormat,
    gridCols,
    hiddenColumns,
    columnLayout,
    handleDuplicateTransaction
  ]);

  const itemKey = useCallback((index: number, data: VirtualRowProps['data']) => {
    return data.transactions[index]?.id || `idx-${index}`;
  }, []);

  return { entryLabels, columnLayout, naturalColumnOrder, columnOrder, setColumnWidth, moveColumn, resetColumnLayout, formId, filterCriteria, onFilterApplied, onAction, txActions, onUpdate, onNewEntry, isProMode, isCompactMode, setProMode, setCompactMode, searchTerm, setSearchTerm, viewMode, setViewMode, focusedTxId, focusedTxMissing: Boolean(focusedTxId && !focusedTransaction), focusedTransaction, focusCurrent: current, directFocus, transactionHealth, transactionListCapped, editingDetailsTx, setEditingDetailsTx, isReverseModeModal, setIsReverseModeModal, lockDate, selectedIds, setSelectedIds, toggleSelectAll, parsingQueue, setParsingQueue, splittingTxId, setSplittingTxId, accounts, projects, dragActive, sortConfig, handleSort, splittingTransaction, activeView, transactionsWithBalance, stats, effectiveStats, totalsView, setTotalsView, totalBalancedSum, selectedMetricsResult, activeFilterColumn, setActiveFilterColumn, columnSearchTerms, setColumnSearchTerms, hiddenColumns, show, toggleColumnVisibility, columnFilterValues, toggleColumnFilter, pivotData, isMobileGrid, isTabletGrid, rowHeight, gridCols, selectedTransactions, signedCents, handleExportCSV, handleBulkUpdate, handleBulkSweep, bulkBusy, handleDrag, handleDrop, itemData, itemKey, navigationFields, gridAnnouncement, onGridFocusChange, onGridEdit, focusedCell, editingCell };
}

export type TransactionGridModel = ReturnType<typeof useTransactionGridModel>;

export default function TransactionGrid() {
 return <TransactionGridView {...useTransactionGridModel()} />;
}

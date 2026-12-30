import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useDialog } from '../../hooks/useDialog';
import { useGuardedClose } from '../../hooks/useUnsavedChangesGuard';
import { useState, useEffect, useRef, useId, useMemo } from 'react';
import { Transaction, TransactionLine, ChartAccount } from '../../types';

import { toast } from 'sonner';
import { formatDate, getLocalDateISO } from '../../lib/utils';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../../lib/dimensionUtils';
import { normalizeDimensionsMap, resolveWorkspaceProjectId } from '../../lib/dimensionNodeActions';
import { TruthEngine } from '../../modules/integrity/TruthEngine';
import { isLockedDate } from '../../lib/periodLock';
import { isDocumentEntry } from '../../lib/transactionEdits';
import { TransactionEditModalView } from './TransactionEditModalView';
import { accountUses, fieldUses, rankBest, rankStrings, todayKey, fieldValues } from '../../lib/suggestionRanking';
import { suggestCategory, suggestPayee } from '../../lib/entrySuggestions';
import { previewExchangeDifference, includeExchangeDifference, exchangeDifferenceAccount, sharedExchangeLabels, type ExchangeDifferenceLabels } from '../../lib/exchangeDifferenceDraft';
import { transactionsWords } from '../../locales/areas/transactions';
import { useArea } from '../../locales/useArea';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

/** Assigns deterministic React keys to repeated transaction lines even when lines lack explicit IDs. */
function withOccurrenceKeys<T>(items: readonly T[], identity: (item: T) => string) {
  const occurrences = new Map<string, number>();
  return items.map(item => {
    const content = identity(item);
    const occurrence = occurrences.get(content) ?? 0;
    occurrences.set(content, occurrence + 1);
    return { item, key: JSON.stringify([content, occurrence]) };
  });
}

interface TransactionEditModalProps {
  isOpen: boolean;
  transaction: Transaction;
  accounts: ChartAccount[];
  lockDate?: string | null;
  onClose: () => void;
  onUpdate: (id: string, updates: Partial<Transaction>, original?: Transaction) => void | boolean | Promise<void | boolean>;
  refreshError?: boolean;
  onRetryRefresh?: () => void;
  isReverseAndCorrectMode?: boolean;
  onReverseAndCorrect?: (id: string, reversalDate: string, reason: string, replacement?: Partial<Transaction>) => Promise<unknown>;
}

/** Builds form state, stable line keys, and save handlers for editing or reversing a ledger transaction. */
function useTransactionEditModalModel({
  isOpen,
  transaction,
  accounts,
  lockDate,
  onClose,
  onUpdate,
  refreshError,
  onRetryRefresh,
  isReverseAndCorrectMode: initialReverseMode = false,
  onReverseAndCorrect
}: TransactionEditModalProps) {
  const words = useArea(transactionsWords);
  const [originalTransaction] = useState(transaction);
  const formId = useId();
  const canEdit = useCurrentRole() !== 'viewer';
  const storeBaseCurrency = useLedgerStore(s => s.baseCurrency);
  const currentWorkspace = useAuthStore(s => s.getCurrentWorkspace());
  const baseCurrency = currentWorkspace?.currency || storeBaseCurrency || openBooksCurrency();
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const vendors = useLedgerStore(s => s.vendors || []);
  useLedgerCollections('vendors');
  const todayISO = getLocalDateISO();
  const [isReverseMode, setIsReverseMode] = useState(initialReverseMode);
  const [reversalDate, setReversalDate] = useState(() => todayISO);
  const [correctionReason, setCorrectionReason] = useState(() => words('transactionEditModal.correction', { description: transaction?.description || 'transaction' }));

  // In reverse mode on a locked transaction, suggest an open date (today) for the replacement
  const initialTxDate = transaction?.date || '';
  const lockException = useLedgerStore(s => s.lockException);
  const closed = (d: string) => !!d && isLockedDate(d, lockDate, lockException);
  const isOriginalLocked = closed(initialTxDate);
  const [date, setDate] = useState(() => {
    if (initialReverseMode && isOriginalLocked) {
      return todayISO > (lockDate || '') ? todayISO : initialTxDate;
    }
    return initialTxDate;
  });

  const [description, setDescription] = useState(() => transaction?.description || '');
  const [payee, setPayee] = useState(() => transaction?.payee || '');
  const [type, setType] = useState<Transaction['type']>(transaction.type || 'actual');
  const [status, setStatus] = useState<Transaction['status']>(transaction.status || 'completed');
  const [project, setProject] = useState(() => transaction?.project || '');
  const [isCleared, setIsCleared] = useState(() => transaction?.isCleared || false);
  const [isFlagged, setIsFlagged] = useState(() => transaction?.isFlagged || false);
  const [fileUrls, setFileUrls] = useState<string[]>(() => transaction?.fileUrls || []);
  const [originalCurrency, setOriginalCurrency] = useState(() => transaction?.originalCurrency || transaction?.currency || baseCurrency);
  const [exchangeRate, setExchangeRate] = useState<number>(() => transaction?.exchangeRate || 1.0);
  const [isFetchingRate, setIsFetchingRate] = useState(false);
  useLedgerStore(s => s.classes);
  useLedgerStore(s => s.locations);
  const projects = useLedgerStore(s => s.projects);
  const transactions = useLedgerStore(s => s.transactions);
  // KBD-2: best first in the payee, project and account lists
  const today = todayKey();
  const guessedPayee = useMemo(() => suggestPayee(description, transactions || []), [description, transactions]);
  const payeeChoices = useMemo(() => rankStrings(fieldValues(transactions, t => t.payee), fieldUses(transactions, t => t.payee, today), guessedPayee), [transactions, today, guessedPayee]);
  const projectChoices = useMemo(() => rankStrings([...(projects || []).filter(p => p.status !== 'archived').map(p => p.name), ...fieldValues(transactions, t => t.project)], fieldUses(transactions, t => t.project, today)), [projects, transactions, today]);
  const guessedAccountId = useMemo(() => suggestCategory(description, transactions || [], accounts)?.id ?? null, [description, transactions, accounts]);
  const rankedAccounts = useMemo(() => rankBest(accounts, { idOf: a => a.id, nameOf: a => a.name, uses: accountUses(transactions, today), firstId: guessedAccountId }), [accounts, transactions, today, guessedAccountId]);
  const activeDimensions = currentWorkspace?.dimensions || DEFAULT_WORKSPACE_DIMENSIONS;
  
  // Manage lines for splitting and multiple assignments
  const [lines, setLines] = useState<TransactionLine[]>(() => transaction?.lines ? transaction.lines.map(l => ({ ...l })) : []);

  // Approval belongs to this exact draft and workspace, never to a later edit or another book.
  const [fxAccountId, setFxAccountId] = useState('');
  // CUR-3: labels on the exchange-difference line; null means "what every source line agrees on"
  const [fxLabelsChosen, setFxLabelsChosen] = useState<ExchangeDifferenceLabels | null>(null);
  const [fxApprovedKey, setFxApprovedKey] = useState('');
  const openedWorkspaceId = useRef(currentWorkspace?.id);
  useEffect(() => useAuthStore.subscribe((state, previous) => {
    if (state.currentWorkspaceId !== previous.currentWorkspaceId || state.user !== previous.user || state.workspaces !== previous.workspaces) {
      setFxApprovedKey(''); setFxAccountId('');
    }
  }), []);
  const fxAccounts = accounts.filter(account => exchangeDifferenceAccount(account) &&
    (!account.workspaceId || account.workspaceId === currentWorkspace?.id) && (!account.currency || account.currency === baseCurrency));
  const draftCurrencyChanged = originalCurrency !== (transaction.originalCurrency || transaction.currency || baseCurrency);
  const draftRateChanged = exchangeRate !== (transaction.exchangeRate || 1);
  const draftAmountsChanged = lines.length !== transaction.lines.length || lines.some((line, index) =>
    line.amountCents !== transaction.lines[index]?.amountCents);
  const fxDraftLines = lines.map(line => {
    const draft = { ...line };
    if (draft.exchangeRate === undefined || (draftRateChanged && draft.exchangeRate === (transaction.exchangeRate || 1))) draft.exchangeRate = exchangeRate;
    if (draftCurrencyChanged || draftRateChanged || draftAmountsChanged) delete draft.baseAmountCents;
    // the header project fills lines without one when saving, so the preview (and its approval) sees it too
    if (!draft.project && !(draft.dimensions as Record<string, unknown> | undefined)?.project && project.trim()) draft.project = project.trim();
    return draft;
  });
  const fxPreview = transaction.currency !== baseCurrency
    ? previewExchangeDifference(fxDraftLines, originalCurrency, baseCurrency, exchangeRate) : null;
  const fxLabels: ExchangeDifferenceLabels = fxLabelsChosen ?? (fxPreview ? sharedExchangeLabels(fxPreview.lines) : {});
  // a label change, like any other change, needs the difference approved again
  const fxPreviewKey = JSON.stringify([currentWorkspace?.id, transaction.id, date, originalCurrency, baseCurrency, exchangeRate, fxDraftLines, fxAccountId, fxLabels]);
  const fxApproved = fxApprovedKey === fxPreviewKey;

  // UI-only keys are initialized once and survive changes to editable line fields.
  const [lineKeys, setLineKeys] = useState(() => withOccurrenceKeys(lines, line =>
    line.id || JSON.stringify([line.accountId, line.description, line.amountCents, line.project, line.class, line.location])
  ).map(({ key }) => `existing-${key}`));
  const nextLineKey = useRef(0);

  const txRec = transaction as unknown as Record<string, unknown> | undefined;
  const isDocBacked = isDocumentEntry(transaction) || Boolean(
    txRec?.invoiceId ||
    txRec?.billId ||
    txRec?.paymentId ||
    txRec?.creditNoteId ||
    txRec?.vendorCreditId ||
    txRec?.depositId ||
    txRec?.payRunId,
  );
  const isLocked = !canEdit || (!isReverseMode && closed(date)) || (!isReverseMode && isDocBacked);

  // Sum positive (debit) legs so balanced double-entry journals show their actual gross amount instead of 0
  const debitTotalCents = lines.reduce((sum, l) => sum + ((l.amountCents || 0) > 0 ? (l.amountCents || 0) : 0), 0);
  const totalAmountCents = debitTotalCents > 0 ? debitTotalCents : Math.abs(lines.reduce((sum, l) => sum + (l.amountCents || 0), 0));
  
  // Let's compute if the line items sum up correctly
  const sumLines = lines.reduce((sum, l) => sum + (l.amountCents || 0), 0);

  const lineKeysRef = useRef(lineKeys);
  useEffect(() => {
    lineKeysRef.current = lineKeys;
  }, [lineKeys]);

  const handleAddLine = () => {
    const defaultAcc = accounts.find(a => a.type === 'expense') || accounts[0];
    const key = `added-${nextLineKey.current++}`;
    const nextKeys = [...lineKeysRef.current, key];
    lineKeysRef.current = nextKeys;
    setLines(prev => [...prev, { 
      accountId: defaultAcc?.id || '', 
      accountName: defaultAcc?.name || '', 
      amountCents: 0 
    }]);
    setLineKeys(nextKeys);
  };

  const handleRemoveLine = (index: number) => {
    if (lines.length <= 1) {
      toast.error(words('transactionEditModal.leastOneDoubleEntrySplit'));
      return;
    }
    const nextKeys = lineKeysRef.current.filter((_, i) => i !== index);
    lineKeysRef.current = nextKeys;
    setLines(prev => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
    setLineKeys(nextKeys);
  };

  /** Updates a single transaction line functionally using its stable row key (ignoring completions for deleted rows). */
  const handleLineChange = (
    index: number,
    updates: Partial<TransactionLine> | ((current: TransactionLine) => Partial<TransactionLine>),
    lineKey?: string,
  ) => {
    setLines(prev => {
      let targetIdx = index;
      if (lineKey !== undefined) {
        targetIdx = lineKeysRef.current.indexOf(lineKey);
        if (targetIdx < 0) return prev;
      }
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const current = prev[targetIdx];
      const patch = typeof updates === 'function' ? updates(current) : updates;
      const next = [...prev];
      next[targetIdx] = { ...current, ...patch };
      return next;
    });
  };

  const savingRef = useRef(false);

  /** Validates double-entry balance, normalizes dimension nodes, preserves workspace project IDs, and commits changes. */
  const saveDraft = async (): Promise<boolean> => {
    if (currentWorkspace?.id !== openedWorkspaceId.current || (transaction.workspaceId && transaction.workspaceId !== currentWorkspace?.id)) {
      toast.error(words('transactionEditModal.workspaceChangedCloseEntryReopen'));
      return false;
    }
    if (!isReverseMode && isDocBacked) {
      toast.error(words('transactionEditModal.entryBelongsDocumentVoidCredit'));
      return false;
    }
    if (isLocked) {
      toast.error(words('transactionEditModal.periodSealedChangesProhibitedProtect'));
      return false;
    }

    if (!description.trim()) {
      toast.error(words('transactionEditModal.descriptionMustBeSpecified'));
      return false;
    }

    // Check if any line has unassigned account
    const hasUnassigned = lines.some(l => !l.accountId || l.accountId === '' || l.accountId === 'uncategorized' || l.accountId === 'unassigned');
    if (hasUnassigned) {
      toast.error(words('transactionEditModal.allTransactionLedgerLinesMust'));
      return false;
    }

    // Perform rigid double-entry offset check to protect ledger consistency
    const balancedSum = lines.reduce((acc, l) => acc + (l.amountCents || 0), 0);
    if (balancedSum !== 0) {
      toast.error(words('transactionEditModal.doubleEntryViolationDebitsPositive'));
      return false;
    }

    // In double-entry ledger bookkeeping, the gross transaction size is the total debit value (or absolute credit size)
    let calculatedTotal = Math.abs(TruthEngine.deriveSignedTotal(lines, accounts));

    const currentNodes = useLedgerStore.getState().dimensionNodes || [];
    const workspaceProjects = useLedgerStore.getState().projects || [];
    const isForeignCurrency = Boolean(originalCurrency && originalCurrency !== baseCurrency);
    const originalLines = transaction.lines || [];
    // Explicit home amounts must be supplied on every line or on none (settleHomeCurrency).
    // Recompute the whole set only when the source figures actually change.
    const currencyChanged = originalCurrency !== (transaction.originalCurrency || transaction.currency || baseCurrency);
    const amountsChanged = lines.length !== originalLines.length || lines.some((line, index) =>
      line.amountCents !== originalLines[index]?.amountCents ||
      (line.id !== undefined && originalLines[index]?.id !== undefined && line.id !== originalLines[index]?.id)
    );
    const oldHeaderRate = transaction.exchangeRate || 1;
    const headerRateChanged = exchangeRate !== oldHeaderRate;
    // JournalEntryModal posts foreign-denominated journals in home minor units:
    // amountCents === baseAmountCents while currency is the books' currency.
    // Reapplying the header rate to these amounts would double-convert them.
    const homeNativeFx = isForeignCurrency && transaction.currency === baseCurrency &&
      originalLines.length > 0 &&
      originalLines.every(line => Number.isSafeInteger(line.baseAmountCents) &&
        line.amountCents === line.baseAmountCents);
    if (homeNativeFx && (headerRateChanged || currencyChanged)) {
      toast.error(words('transactionEditModal.journalAlreadyPostedBooksCurrency'));
      return false;
    }
    const recalculateBaseAmounts = currencyChanged || amountsChanged || headerRateChanged;
    let finalLines: TransactionLine[] = lines.map(l => {
      const acc = accounts.find(a => a.id === l.accountId);
      const normalizedDims = normalizeDimensionsMap(l.dimensions, currentNodes);
      const rawLineProject = l.project || project.trim() || undefined;
      const matchedLineProjectId =
        rawLineProject || normalizedDims?.project
          ? resolveWorkspaceProjectId([l.project, normalizedDims?.project, !l.project && !normalizedDims?.project ? project.trim() : undefined], workspaceProjects, currentNodes)
          : undefined;
      const cleanedBase = { ...l } as TransactionLine & { currency?: string };
      if (homeNativeFx) {
        // These figures are already home amounts, including on edited lines.
        // Keep a complete explicit base set; never multiply them by the header rate.
        cleanedBase.baseAmountCents = cleanedBase.amountCents;
        delete cleanedBase.exchangeRate;
      } else if (isForeignCurrency) {
        // Foreign-native journals may have per-line rates (including rate 1 for
        // the FX difference line) and explicit home amounts. Preserve them on metadata edits.
        // Lines following the previous header rate follow an edited header. Explicit
        // rates different from the header (e.g. an FX-difference leg at 1) stay fixed.
        if (cleanedBase.exchangeRate === undefined ||
            (headerRateChanged && cleanedBase.exchangeRate === oldHeaderRate)) {
          cleanedBase.exchangeRate = exchangeRate;
        }
        if (recalculateBaseAmounts) delete cleanedBase.baseAmountCents;
      } else if (cleanedBase.exchangeRate !== undefined || cleanedBase.baseAmountCents !== undefined || cleanedBase.currency !== undefined) {
        delete cleanedBase.exchangeRate;
        delete cleanedBase.baseAmountCents;
        delete cleanedBase.currency;
      }
      return {
        ...cleanedBase,
        accountName: acc ? acc.name : l.accountName,
        project: matchedLineProjectId ?? rawLineProject,
        ...(normalizedDims !== l.dimensions ? { dimensions: normalizedDims } : {}),
      };
    });

    let includedFxDifference = false;
    let fxAudit: Transaction['metadata'] | undefined;
    if (fxPreview && !isReverseMode) {
      const account = fxAccounts.find(candidate => candidate.id === fxAccountId);
      const reviewed = previewExchangeDifference(finalLines, originalCurrency, baseCurrency, exchangeRate);
      if (!fxApproved || !account || !reviewed || reviewed.differenceCents !== fxPreview.differenceCents) {
        toast.error(words('transactionEditModal.reviewExchangeDifferenceChooseIts'));
        return false;
      }
      // a chosen project is saved as the workspace project's id, as on the source lines
      const chosenLabels = fxLabelsChosen?.project
        ? { ...fxLabelsChosen, project: resolveWorkspaceProjectId([fxLabelsChosen.project], workspaceProjects, currentNodes) ?? fxLabelsChosen.project }
        : fxLabelsChosen;
      finalLines = includeExchangeDifference(reviewed, account, chosenLabels ?? sharedExchangeLabels(reviewed.lines));
      calculatedTotal = finalLines.reduce((sum, line) => sum + Math.max(0, line.amountCents), 0);
      includedFxDifference = true;
      fxAudit = { exchangeDifference: { version: 1, sourceCurrency: originalCurrency, homeCurrency: baseCurrency,
        accountId: account.id, differenceCents: reviewed.differenceCents, sourceLines: reviewed.sourceLines } };
    }

    if (isReverseMode) {
      if (closed(reversalDate)) {
        toast.error(words('transactionEditModal.reversalDateMustBeOpen', { reversalDate: formatDate(reversalDate), lockDate: formatDate(lockDate) }));
        return false;
      }
      if (closed(date)) {
        toast.error(words('transactionEditModal.replacementDateMustBeOpen', { date: formatDate(date), lockDate: formatDate(lockDate) }));
        return false;
      }
      if (!onReverseAndCorrect) {
        toast.error(words('transactionEditModal.reverseCorrectOperationNotAvailable'));
        return false;
      }

      await onReverseAndCorrect(transaction.id, reversalDate, correctionReason.trim(), {
        date,
        description: description.trim(),
        payee: payee.trim() || undefined,
        type,
        status,
        project: project.trim() || undefined,
        isCleared,
        isFlagged,
        fileUrls,
        currency: homeNativeFx ? transaction.currency : (isForeignCurrency ? originalCurrency : baseCurrency),
        originalCurrency: originalCurrency !== baseCurrency ? originalCurrency : undefined,
        exchangeRate: originalCurrency !== baseCurrency ? exchangeRate : undefined,
        lines: finalLines,
        totalAmountCents: calculatedTotal
      });
      onClose();
      return true;
    }

    const saveResult = await onUpdate(transaction.id, {
      date,
      description: description.trim(),
      payee: payee.trim() || undefined,
      type,
      status,
      project: project.trim() || undefined,
      isCleared,
      isFlagged,
      fileUrls,
      ...(transaction.currency !== undefined || isForeignCurrency
        ? { currency: includedFxDifference ? baseCurrency : (homeNativeFx ? transaction.currency : (isForeignCurrency ? originalCurrency : baseCurrency)) }
        : {}),
      originalCurrency: isForeignCurrency ? originalCurrency : undefined,
      exchangeRate: isForeignCurrency ? exchangeRate : undefined,
      lines: finalLines,
      ...(fxAudit ? { metadata: { ...transaction.metadata, ...fxAudit } } : {}),
      totalAmountCents: calculatedTotal
    }, originalTransaction);
    if (saveResult === false) return false;

    toast.success(words('transactionEditModal.ledgerStateSynchronizedExtremePrecision'));
    onClose();
    return true;
  };

  const handleSave = async (): Promise<boolean> => {
    if (savingRef.current) return false;
    savingRef.current = true;
    try {
      return await saveDraft();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : words('transactionEditModal.couldNotRecordEntryYour'));
      return false;
    } finally {
      savingRef.current = false;
    }
  };

  const handleSaveRef = useRef(handleSave);
  useEffect(() => { handleSaveRef.current = handleSave; });

  const txSnapshot = JSON.stringify([
    date, description, payee, project, type, status, isCleared, isFlagged,
    originalCurrency, exchangeRate, fileUrls, lines,
    isReverseMode, reversalDate, correctionReason,
  ]);
  const txInitKey = `${isOpen}:${transaction?.id ?? ''}:${initialReverseMode}`;
  const [txInit, setTxInit] = useState({ key: txInitKey, snap: txSnapshot });
  if (txInit.key !== txInitKey) setTxInit({ key: txInitKey, snap: txSnapshot });
  const txDirty = txSnapshot !== txInit.snap;
  const requestClose = useGuardedClose(txDirty, words('transactionEditModal.transaction'), onClose, isOpen);

  useEffect(() => {
    if (!isOpen) return;
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault(); // and no second save by the app-wide key
        void handleSaveRef.current();
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [isOpen]);

  const { dialogProps, titleId } = useDialog(requestClose, isOpen);
  if (!isOpen) return null;

  return { refreshError, onRetryRefresh, fxPreview, fxAccounts, fxAccountId, setFxAccountId, fxLabels, setFxLabelsChosen, fxApproved, setFxApprovedKey, fxPreviewKey, transaction, accounts, vendors, lockDate, onClose: requestClose, onReverseAndCorrect, withOccurrenceKeys, formId, baseCurrency, isDocBacked, dimensionNodes, isReverseMode, setIsReverseMode, reversalDate, setReversalDate, correctionReason, setCorrectionReason, date, setDate, description, setDescription, payee, setPayee, type, setType, status, setStatus, project, setProject, isCleared, setIsCleared, isFlagged, setIsFlagged, fileUrls, setFileUrls, originalCurrency, setOriginalCurrency, exchangeRate, setExchangeRate, isFetchingRate, setIsFetchingRate, transactions, payeeChoices, guessedPayee, projectChoices, rankedAccounts, guessedAccountId, activeDimensions, lines, lineKeys, isLocked, totalAmountCents, sumLines, handleAddLine, handleRemoveLine, handleLineChange, handleSave, dialogProps, titleId };
}

export type TransactionEditModalModel = NonNullable<ReturnType<typeof useTransactionEditModalModel>>;

export default function TransactionEditModal(props: Parameters<typeof useTransactionEditModalModel>[0]) {
  const model = useTransactionEditModalModel(props);
  return model ? <TransactionEditModalView {...model} /> : null;
}

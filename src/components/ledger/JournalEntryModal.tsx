import { runCommand, ServerCommandError } from '../../lib/runCommand';
import { useNativeFormErrors } from '../../hooks/useNativeFormErrors';
import { useDialog } from '../../hooks/useDialog';
import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useFormDraft } from '../../hooks/useFormDraft';
import { User } from '../../lib/db/auth';
import { ChartAccount, JournalLine } from '../../types';
import { 
  AlertCircle, 
  CheckCircle2,
  X,
  ArrowRightLeft,
  Type as TypeIcon
} from 'lucide-react';
import DocumentLineEditor, { type JournalEditorLine } from '../common/DocumentLineEditor';
import { motion, AnimatePresence } from 'motion/react';
import { cn, getLocalDateISO, formatCurrency, safeConfirm, formatDate } from '../../lib/utils';
import { getIdToken } from '../../firebase';
import { toast } from 'sonner';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { isPostable } from '../../lib/txFilters';
import { convertMinorUnits, openBooksCurrency } from '../../lib/currencyMinorUnits';
import AsyncButton from '../ui/AsyncButton';
import { MatchingEngine } from '../../lib/MatchingEngine';
import { SpellChecker } from '../../lib/algorithms';
import { useSuggestedRate } from '../../hooks/useSuggestedRate';
import { useStartingCurrency } from '../../hooks/useStartingCurrency';
import CurrencyDefaultNote from '../common/CurrencyDefaultNote';
import { documentCurrencies } from '../../lib/exchangeRates';
import { balancedInCurrency } from '../../lib/documentCurrencyChange';
import { firstOfNextMonth, reversalDateProblem, withReversal } from '../../lib/autoReversal';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import CustomFieldInputs from '../ui/CustomFieldInputs';
import { customFieldRequiredProblem, type CustomFieldDef } from '../../lib/customFields';
import { DEFAULT_WORKSPACE_DIMENSIONS } from '../../lib/dimensionUtils';
import {
  ensureDimensionNodesInMap,
  normalizeDimensionInputToNodeId,
  resolveWorkspaceProjectId,
} from '../../lib/dimensionNodeActions';
import { resolveAccountRole } from '../../lib/accountUtils';
import { isLockedDate } from '../../lib/periodLock';
import { describeError } from '../../lib/errorRemedies';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { savedInOtherWorkspace, workspaceChangedSince } from '../../lib/saveWorkspace';
import { formLines, templateLines, templateProblem, templateSummary, type JournalTemplate } from '../../lib/journalTemplates';
import { listJournalTemplates, removeJournalTemplate, saveJournalTemplate } from '../../services/journalTemplateActions';
import { attachFiles, attachSummary } from '../../services/attachmentActions';
import StagedAttachmentsField from '../common/StagedAttachmentsField';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { requiredLabelRules, requiredLabelWarnings } from '../../lib/requiredLabels';
import { findDuplicateEntry } from '../../areas/accounting/domain/duplicateEntry';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';
import { serverAnswer } from '../../locales/serverAnswer';

interface JournalEntryModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User;
  accounts: ChartAccount[];
  workspaceId: string;
  /** Start from another entry's lines (K-05 "Duplicate"); the date is today and nothing is posted until saved. */
  /** BD-03: `adjusting` marks an accountant's adjusting entry (year-end, audit) */
  initialEntry?: { description?: string; reference?: string; lines: JournalLine[]; adjusting?: boolean };
}

/** Edit a journal draft; field alerts describe existing refusals without changing posting rules. */
export default function JournalEntryModal({ isOpen, onClose, user, accounts, workspaceId, initialEntry }: JournalEntryModalProps) {
  const tx = useArea(ledgerWords);
  const [description, setDescription] = useState(initialEntry?.description || '');
  const [date, setDate] = useState(getLocalDateISO());
  const [reference, setReference] = useState('');
  // R-05: an accrual that undoes itself (on the 1st of the next month unless another date is chosen)
  const [autoReverse, setAutoReverse] = useState(false);
  const [adjusting, setAdjusting] = useState(Boolean(initialEntry?.adjusting));
  const [reverseOnTyped, setReverseOnTyped] = useState('');
  const reverseOn = reverseOnTyped || (date ? firstOfNextMonth(date) : '');
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [showDimensions, setShowDimensions] = useState(() => Boolean(initialEntry?.lines.some(l => Object.values(l.dimensions || {}).some(Boolean))));
  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const isGuest = useAuthStore(state => state.isGuest);
  
  const baseCurrency = useLedgerStore(state => state.baseCurrency);
  const lockDate = useLedgerStore(state => state.lockDate);
  const lockException = useLedgerStore(state => state.lockException);
  const workspace = useAuthStore(state => state.getCurrentWorkspace());
  const journalCustomFields = (workspace?.customFields || []) as CustomFieldDef[];
  const [journalCustomValues, setJournalCustomValues] = useState<Record<string, unknown>>({});
  const activeDimensions = (workspace?.dimensions || DEFAULT_WORKSPACE_DIMENSIONS).filter(d => d.id !== 'category');
  
  const [transactionCurrency, setTransactionCurrency] = useState(baseCurrency || openBooksCurrency());
  // the rate the person confirms (filled from the last one used or today's; never a made-up one, L-190)
  const [exchangeRate, setExchangeRate] = useState<number | null>(null);
  const [rateTyped, setRateTyped] = useState(false);
  
  // the dialog stays mounted: a rate typed for the last entry is not this one's
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (rateTyped) { setRateTyped(false); setExchangeRate(null); }
  }

  const isLocked = !!date && isLockedDate(date, lockDate, lockException);

  const nextLineKey = useRef(0);
  const toEditorLine = (l: Partial<JournalLine>, id: string): JournalEditorLine => ({
    id,
    description: '',
    accountId: l.accountId || '',
    accountName: l.accountName || '',
    debit: l.debit || 0,
    credit: l.credit || 0,
    amountCents: (l.debit || 0) > 0 ? (l.debit || 0) : -(l.credit || 0),
    class: l.class,
    location: l.location,
    project: l.project,
    dimensions: { ...(l.dimensions || {}) },
  });

  const [lines, setLines] = useState<JournalEditorLine[]>(() => initialEntry?.lines.length
    ? initialEntry.lines.map((l, i) => toEditorLine(l, `initial-${i}`))
    : [
      toEditorLine({}, 'initial-first'),
      toEditorLine({}, 'initial-second'),
    ]);

  // BD-09 / CA-27: start from a saved template, or keep these lines as one
  const role = useCurrentRole();
  const canSaveTemplates = role === 'owner' || role === 'accountant' || role === 'bookkeeper';
  const [templates, setTemplates] = useState<JournalTemplate[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [templateName, setTemplateName] = useState<string | null>(null);
  const [templateBusy, setTemplateBusy] = useState(false);
  const [savingEntry, setSavingEntry] = useState(false);
  const chosenTemplate = templates.find(t => t.id === templateId);

  useEffect(() => {
    if (!isOpen || !workspaceId) return;
    let live = true;
    // templates are a convenience: the form works the same without them
    listJournalTemplates(workspaceId).then(list => { if (live) setTemplates(list); }).catch((err) => { console.warn('[JournalEntryModal] Journal templates unavailable:', err); });
    return () => { live = false; };
  }, [isOpen, workspaceId]);

  const applyTemplate = (id: string) => {
    setTemplateId(id);
    const template = templates.find(t => t.id === id);
    if (!template) return;
    const { lines: filled, missing } = formLines(template, accounts);
    while (filled.length < 2) filled.push({ accountId: '', accountName: '', debit: 0, credit: 0, dimensions: {} });
    // a template's amounts are numbers in the book's currency; a currency the person chose keeps the same numbers
    const hasAmounts = filled.some(l => Number(l.debit) || Number(l.credit));
    if (hasAmounts && !starting.picked) starting.follow(baseCurrency);
    const templateRows = filled.map(l => toEditorLine(l, `template-${nextLineKey.current++}`));
    setLines(hasAmounts && starting.picked ? balancedInCurrency(templateRows, { from: baseCurrency, to: transactionCurrency }) : templateRows);
    if (template.description) setDescription(template.description);
    setAdjusting(Boolean(template.adjusting));
    if (missing) toast.warning(missing === 1 ? tx('journalEntryModal.1LineWasLeftOut') : tx('journalEntryModal.linesWereLeftOutAccount', { missing }));
  };

  const saveTemplate = async () => {
    if (templateBusy) return;
    const input = { name: (templateName || '').trim(), description: description.trim(), adjusting, lines: templateLines(balancedInCurrency(lines, { from: transactionCurrency, to: baseCurrency })) };
    const problem = templateProblem(input, new Set(accounts.map(a => a.id)));
    if (problem) { toast.error(problem); return; }
    setTemplateBusy(true);
    try {
      const { template, replaced } = await saveJournalTemplate(workspaceId, input);
      setTemplates(list => [...list.filter(t => t.id !== template.id), template].sort((a, b) => a.name.localeCompare(b.name)));
      setTemplateId(template.id);
      setTemplateName(null);
      toast.success(replaced ? tx('journalEntryModal.templateReplaced', { name: template.name }) : tx('journalEntryModal.savedAsTemplate', { name: template.name }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally { setTemplateBusy(false); }
  };

  const removeTemplate = async () => {
    if (templateBusy || !chosenTemplate || !safeConfirm(tx('journalEntryModal.removeTemplateEntriesAlreadyMade', { name: chosenTemplate.name }))) return;
    setTemplateBusy(true);
    try {
      await removeJournalTemplate(workspaceId, chosenTemplate.id);
      setTemplates(list => list.filter(t => t.id !== chosenTemplate.id));
      setTemplateId('');
      toast.success(tx('journalEntryModal.templateRemoved', { name: chosenTemplate.name }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally { setTemplateBusy(false); }
  };

  // EU-B3: a typed entry is kept in this browser until it is recorded or discarded (closing keeps it)
  const draftValue = { description, date, reference, lines, currency: transactionCurrency, exchangeRate, rateTyped };
  // I-07/F-9: the invoice and bill dialogs already ask before discarding a typed form; the journal
  // entry is the other primary bookkeeping form and had no such guard (its draft was kept, but the
  // typed entry itself was gone on a stray backdrop click).
  const formDirty = Boolean(description.trim() || reference.trim() || lines.some(l => l.accountId || Number(l.debit) || Number(l.credit)));
  const draft = useFormDraft({
    form: 'journal-entry', workspaceId, open: isOpen,
    dirty: formDirty,
    value: draftValue,
    restore: (kept: typeof draftValue) => { setDescription(kept.description); setDate(kept.date); setReference(kept.reference); setLines(kept.lines);
      // the kept amounts are in the currency they were typed in (a draft from before it was kept: the book's)
      setTransactionCurrency(kept.currency || baseCurrency); setExchangeRate(kept.exchangeRate ?? null); setRateTyped(kept.rateTyped ?? Boolean(kept.exchangeRate));
      starting.restored(kept.currency || baseCurrency, true, kept.exchangeRate ? { rate: kept.exchangeRate } : undefined); },
    valid: (v: unknown): v is typeof draftValue => typeof v === 'object' && v !== null && Array.isArray((v as { lines?: unknown }).lines) && (v as { lines: unknown[] }).lines.length > 0,
  });
  const requestClose = () => {
    if (savingEntry) return;
    if (!formDirty || safeConfirm(tx('journalEntryModal.discardYourChangesJournalEntry'))) { draft.clear(); onClose(); }
  };
  // refresh, back and closing the tab cannot be intercepted by the dialog, so they ask here
  // Gitar #1033: Ledger.tsx keeps this dialog mounted and toggles `isOpen`, so the guard must be
  // armed only while it is actually open.
  useUnsavedChangesGuard(formDirty, tx('journalEntryModal.youHaveUnsavedChangesJournal'), isOpen);
  const { dialogProps, titleId } = useDialog(requestClose, isOpen);

  const transactions = useLedgerStore(s => s.transactions);
  const usedRates = useMemo(() => transactions
    .filter(t => t.originalCurrency && typeof t.exchangeRate === 'number')
    .map(t => ({ currency: t.originalCurrency, exchangeRate: t.exchangeRate, date: t.date })), [transactions]);
  const rateNote = useSuggestedRate({
    currency: transactionCurrency, homeCurrency: baseCurrency || openBooksCurrency(), enabled: !rateTyped, docs: usedRates, date,
    onRate: rate => setExchangeRate(rate),
  });
  const currencyChoices = useMemo(() => documentCurrencies(baseCurrency || openBooksCurrency(), transactionCurrency, usedRates), [baseCurrency, transactionCurrency, usedRates]);
  const starting = useStartingCurrency({
    // a copied entry's amounts are already in the book's currency
    isOpen, isNew: !initialEntry, lines, home: baseCurrency, current: transactionCurrency,
    untouched: lines.every(l => !Number(l.debit) && !Number(l.credit)),
    onChange: (code, known, kept) => {
      setTransactionCurrency(code); setExchangeRate(known?.rate ?? null); setRateTyped(Boolean(known));
      const change = { from: transactionCurrency, to: code, kept }, keep = {};
      setLines(prev => balancedInCurrency(prev, change));
      balancedInCurrency(lines, { ...change, keep });
      return keep;
    },
  });
  const analyticalPatternCache = useLedgerStore(s => s.analyticalPatternCache);
  const autoRules = useLedgerStore(s => s.autoRules);
  const matchingThreshold = useLedgerStore(s => s.matchingThreshold);
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  
  const engine = useMemo(() => new MatchingEngine(autoRules, analyticalPatternCache, undefined, matchingThreshold, transactions.filter(isPostable), dimensionNodes, accounts), [autoRules, analyticalPatternCache, transactions, matchingThreshold, dimensionNodes, accounts]);
  
  const spellChecker = useMemo(() => {
    const dictionary = [
      ...accounts.map(a => a.name),
      ...Object.keys(analyticalPatternCache || {})
    ];
    return new SpellChecker(dictionary);
  }, [accounts, analyticalPatternCache]);

  const handleDescriptionChange = (val: string) => {
    setDescription(val);
    
    // Spell Check Logic
    const words = val.split(/\s+/);
    const lastWord = words[words.length - 1];
    if (lastWord && lastWord.length > 3) {
      const closest = spellChecker.findClosest(lastWord, 1);
      if (closest && closest.toLowerCase() !== lastWord.toLowerCase()) {
        setSuggestion(closest);
      } else {
        setSuggestion(null);
      }
    } else {
      setSuggestion(null);
    }

    if (val.length > 3) {
      const match = engine.resolveCategory(val);
      if (match) {
        const found = accounts.find(a => a.name === match.accountName);
        if (found && lines[0].accountId === '') {
          setLines(prev => prev.map((lineItem, i) => i === 0 ? { ...lineItem, accountId: found.id, accountName: found.name } : lineItem));
          toast.info(tx('journalEntryModal.smartCategorySuggestingBasedRule', { name: found.name }), { duration: 2000 });
        }
      }
    }
  };

  const totals = useMemo(() => {
    const debit = lines.reduce((sum, l) => sum + (l.debit || 0), 0);
    const credit = lines.reduce((sum, l) => sum + (l.credit || 0), 0);
    return { debit, credit, isBalanced: debit === credit && (debit > 0 || (lines.length >= 2 && lines.some(l => l.accountId))) };
  }, [lines]);
  // F-8: warn when this date and these account-and-amount lines match a live entry. The save goes on.
  const duplicateEntry = useMemo(() => {
    if (!date || !totals.isBalanced) return undefined;
    const rate = transactionCurrency === baseCurrency ? 1 : exchangeRate;
    if (!(rate && rate > 0)) return undefined;
    const shaped = lines
      .filter(l => l.accountId && ((l.debit || 0) > 0 || (l.credit || 0) > 0))
      .map(l => {
        const signed = (l.debit || 0) > 0 ? (l.debit || 0) : -(l.credit || 0);
        return { accountId: l.accountId, amountCents: transactionCurrency === baseCurrency ? signed : convertMinorUnits(signed, rate, transactionCurrency, baseCurrency) };
      });
    return findDuplicateEntry(transactions, { date, lines: shaped }, baseCurrency);
  }, [transactions, date, lines, transactionCurrency, baseCurrency, exchangeRate, totals.isBalanced]);
  const duplicateEntryText = duplicateEntry
    ? tx('journalEntryModal.likelyDuplicateEntry', { description: duplicateEntry.description || duplicateEntry.id, date: formatDate(duplicateEntry.date) })
    : '';
  const labelWarnings = requiredLabelWarnings(lines, date, workspace?.dimensions, accounts);
  // a line on an account that needs a label shows the label columns, so the warning can be acted on
  const labelRuleAccounts = useMemo(() => new Set(requiredLabelRules(workspace?.dimensions).flatMap(r => [...r.accountIds])), [workspace?.dimensions]);
  const dimensionsShown = showDimensions || lines.some(l => labelRuleAccounts.has(l.accountId));

  const createJournalLine = (): JournalEditorLine =>
    toEditorLine({ class: '', location: '', project: '', dimensions: {} }, `added-${crypto.randomUUID()}`);

  const { formRef, showFieldError } = useNativeFormErrors(isOpen);

  /** Validates double-entry balance, registers line dimension labels sequentially, preserves workspace project IDs, and posts the journal entry. */
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingEntry) return;
    if (isLocked) {
      showFieldError('je-date', tx('journalEntryModal.ledgerPeriodSealedCannotModify', { lockDate: String(lockDate) }));
      toast.error(tx('journalEntryModal.ledgerPeriodSealedCannotModify', { lockDate: String(lockDate) }));
      return;
    }
    const customProblem = customFieldRequiredProblem(journalCustomFields, 'journal', journalCustomValues);
    if (customProblem) { toast.error(customProblem); return; }
    if (!totals.isBalanced) {
      showFieldError('je-line-debit-0', tx('journalEntryModal.journalEntryMustBeBalanced'));
      toast.error(tx('journalEntryModal.journalEntryMustBeBalanced'));
      return;
    }

    setSavingEntry(true);
    try {
      const isForeignCurrency = transactionCurrency !== baseCurrency;
      if (isForeignCurrency && !(exchangeRate && exchangeRate > 0)) {
        showFieldError('je-fx-rate', tx('journalEntryModal.enterExchangeRateHowMuch', { transactionCurrency, baseCurrency }));
        toast.error(tx('journalEntryModal.enterExchangeRateHowMuch', { transactionCurrency, baseCurrency }));
        return;
      }
      const appliedRate = isForeignCurrency ? exchangeRate as number : 1.0;
      
      const filteredLines = lines.filter(l => l.accountId && ((l.debit || 0) > 0 || (l.credit || 0) > 0));
      if (filteredLines.length < 2) {
        const missingAccount = lines.findIndex(line => !line.accountId);
        showFieldError(missingAccount >= 0 ? `je-line-acc-${missingAccount}` : 'je-line-debit-0', tx('journalEntryModal.leastTwoLinesAccountAssignments'));
        toast.error(tx('journalEntryModal.leastTwoLinesAccountAssignments'));
        return;
      }

      const workspaceProjects = useLedgerStore.getState().projects || [];
      const mappedLines: Array<{
        accountId: string;
        accountName: string;
        amountCents: number;
        baseAmountCents?: number;
        class: string | undefined;
        location: string | undefined;
        project: string | undefined;
        dimensions: Record<string, string> | undefined;
      }> = [];
      for (const l of filteredLines) {
        const debitCents = l.debit || 0;
        const creditCents = l.credit || 0;
        const signedMinor = debitCents > 0 ? debitCents : -creditCents;
        const baseCents = isForeignCurrency
          ? convertMinorUnits(signedMinor, appliedRate, transactionCurrency, baseCurrency)
          : signedMinor;
        const rawDims = l.dimensions || {};
        const seedDims: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawDims)) {
          if (v && v.trim()) seedDims[k] = v.trim();
        }
        if (l.class && !('class' in rawDims)) seedDims.class = normalizeDimensionInputToNodeId(dimensionNodes, 'class', l.class);
        if (l.location && !('location' in rawDims)) seedDims.location = normalizeDimensionInputToNodeId(dimensionNodes, 'location', l.location);
        if (l.project && !('project' in rawDims)) seedDims.project = normalizeDimensionInputToNodeId(dimensionNodes, 'project', l.project);
        if ((l as typeof l & { world?: string }).world && !('world' in rawDims)) {
          seedDims.world = normalizeDimensionInputToNodeId(dimensionNodes, 'world', (l as typeof l & { world: string }).world);
        }
        const dims = (await ensureDimensionNodesInMap(seedDims)) || seedDims;
        const matchedProjectId = resolveWorkspaceProjectId(
          [l.project, rawDims.project, dims.project],
          workspaceProjects,
          useLedgerStore.getState().dimensionNodes,
        );

        mappedLines.push({
          accountId: l.accountId,
          accountName: l.accountName,
          amountCents: baseCents,
          ...(isForeignCurrency ? { baseAmountCents: baseCents } : {}),
          class: dims.class || undefined,
          location: dims.location || undefined,
          project: matchedProjectId ?? (dims.project || undefined),
          dimensions: Object.keys(dims).length > 0 ? dims : undefined
        });
      }

      // Post any foreign currency rounding difference to an explicit rounding account
      const netImbalanceCents = mappedLines.reduce((sum, l) => sum + l.amountCents, 0);
      if (netImbalanceCents !== 0 && mappedLines.length > 0) {
        const roundingAccount = accounts.find(a => resolveAccountRole(a) === 'fx_rounding');
        if (!roundingAccount) {
          toast.error(tx('journalEntryModal.multiCurrencyRoundingDifferenceDetected'));
          return;
        }
        mappedLines.push({
          accountId: roundingAccount.id,
          accountName: roundingAccount.name,
          amountCents: -netImbalanceCents,
          ...(isForeignCurrency ? { baseAmountCents: -netImbalanceCents } : {}),
          class: undefined,
          location: undefined,
          project: undefined,
          dimensions: undefined
        });
      }

      const totalAmountCents = mappedLines
        .filter(l => l.amountCents > 0)
        .reduce((sum, l) => sum + l.amountCents, 0) || (isForeignCurrency
          ? convertMinorUnits(totals.debit, appliedRate, transactionCurrency, baseCurrency)
          : totals.debit);

      const savedDuplicate = findDuplicateEntry(transactions, { date, lines: mappedLines.map(l => ({ accountId: l.accountId, amountCents: l.amountCents })) }, baseCurrency);
      if (savedDuplicate) {
        toast.warning(tx('journalEntryModal.likelyDuplicateEntry', { description: savedDuplicate.description || savedDuplicate.id, date: formatDate(savedDuplicate.date) }));
      }
      const entryId = `tx_je_${crypto.randomUUID()}`;
      const payload = {
        id: entryId,
        uid: user.uid,
        workspaceId,
        date,
        description,
        reference,
        totalAmountCents,
        currency: baseCurrency,
        originalCurrency: isForeignCurrency ? transactionCurrency : undefined,
        exchangeRate: isForeignCurrency ? appliedRate : undefined,
        type: 'journal',
        status: 'completed',
        lines: mappedLines,
        isCleared: true,
        // an adjusting entry (BD-03): marked so the journal can list and filter them
        metadata: {
          ...(adjusting ? { adjusting: true } : {}),
          ...(Object.values(journalCustomValues).some(v => v !== undefined && v !== null && String(v).trim() !== '')
            ? { customFields: journalCustomValues } : {}),
        },
      };

      const token = await getIdToken();
      if (autoReverse) {
        const problem = reversalDateProblem(date, reverseOn);
        if (problem) { showFieldError('je-reverse-on', problem); toast.error(problem); return; }
      }
      // with a reversal: both entries in one request, so there is never one without the other (R-05)
      // the entry is recorded once even if the request is retried: the id goes with it as the key
      try {
        if (autoReverse) {
          await runCommand({
            path: '/api/v1/transactions/bulk',
            method: 'POST',
            token,
            headers: { 'Idempotency-Key': payload.id },
            body: { transactions: withReversal(payload, reverseOn), workspaceId },
          });
        } else {
          await runCommand({
            path: '/api/v1/transactions',
            method: 'POST',
            token,
            headers: { 'x-operation-id': payload.id },
            body: { transaction: payload },
          });
        }
      } catch (error) {
        // The server answered 2xx and only the answer failed to parse: the entry is recorded. Saying
        // otherwise keeps the form open for a second submission with a fresh id, which records it
        // twice — and an auto-reversing entry would duplicate both halves. Both paths are covered:
        // the bulk request has the same exposure as the single one, and missing it was a real bug.
        if (!(error instanceof ServerCommandError && error.accepted)) throw error;
        toast.info(tx('journalEntryModal.journalEntryWasRecordedIts'));
      }

      // PREV-5: another workspace was opened while the entry was on its way: say where it went
      if (workspaceChangedSince(workspaceId)) toast.info(savedInOtherWorkspace(tx('journalEntryModal.journalEntry2'), workspaceId));
      else toast.success(autoReverse ? tx('journalEntryModal.journalEntryRecordedReverses', { reverseOn: formatDate(reverseOn) }) : tx('journalEntryModal.journalEntryRecorded'));
      if (stagedFiles.length > 0 && workspaceId && user.uid && !useAuthStore.getState().isGuest) {
        const { ok, message } = attachSummary(
          await attachFiles(
            workspaceId,
            user.uid,
            { collection: 'transactions', id: entryId, label: tx('journalEntryModal.journalEntry3', { reference: reference || description || date }).trim() },
            stagedFiles,
          ),
        );
        if (ok) toast.success(message); else toast.error(message);
      }
      draft.clear();
      onClose();
      // Reset form
      setAutoReverse(false);
      setReverseOnTyped('');
      setDescription('');
      setReference('');
      setAdjusting(false);
      setJournalCustomValues({});
      setStagedFiles([]);
      setLines([
        toEditorLine({}, 'initial-first'),
        toEditorLine({}, 'initial-second'),
      ]);
    } catch (error) {
      console.error("Journal Entry Error:", error);
      // PREV-5: why, in words (it said only "Failed to record journal entry"); the entry stays in the form
      const described = describeError(error, 'create', uiLanguageNow());
      toast.error(tx('journalEntryModal.journalEntryNotRecorded', { title: described.title.charAt(0).toLowerCase(), title2: described.title.slice(1) }), { description: described.remedy });
    } finally { setSavingEntry(false); }
  };

  const activeCurrency = (transactionCurrency && /^[A-Z]{3}$/.test(transactionCurrency)) ? transactionCurrency : (baseCurrency || openBooksCurrency());

  return (
    <AnimatePresence>
      {isOpen && (
        <div {...dialogProps} className="fixed inset-0 z-[300] flex items-center justify-center p-4">
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={requestClose}
            className="absolute inset-0 bg-[var(--surface)]/60 backdrop-blur-md"
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="relative w-full max-w-4xl bg-[var(--surface)] rounded-xl shadow-2xl border border-[var(--line)] overflow-hidden flex flex-col max-h-[95dvh] md:max-h-[90dvh]"
          >
            {/* Header */}
            <div className="p-4 md:p-6 lg:p-8 border-b border-[var(--line)] flex items-center justify-between bg-[var(--ink)]/30 gap-4">
              <div className="flex items-center gap-3 md:gap-4">
                <div className="w-10 h-10 md:w-12 md:h-12 bg-[var(--brass)] text-[var(--ink)] rounded-xl flex items-center justify-center shadow-md shrink-0">
                  <ArrowRightLeft size={20} className="md:size-[24px]" />
                </div>
                <div>
                  <h2 id={titleId} className="text-xl md:text-2xl font-bold text-[var(--text)] tracking-tight">{tx('journalEntryModal.newJournalEntry')}</h2>
                  <p className="text-xs md:text-sm text-[var(--muted)] font-medium">{tx('journalEntryModal.recordManualAdjustmentsLedger')}</p>
                </div>
              </div>
              <button aria-label={tx('journalEntryModal.close')} onClick={requestClose} disabled={savingEntry} aria-busy={savingEntry} className="dialog-close p-2 hover:bg-[var(--ink)] rounded-full transition-colors shrink-0 cursor-pointer disabled:opacity-50"><X size={20} className="text-[var(--muted)]" /></button>
            </div>

            {/* Form Content */}
            {draft.banner}
            <div role="region" aria-labelledby={titleId} tabIndex={0} aria-busy={savingEntry} className="flex-1 min-h-0 overflow-y-auto">{/* NOSONAR: S6845 — focusable scrollable dialog body */}
            <form ref={formRef} onSubmit={handleSubmit} className="p-4 md:p-6 lg:p-8 space-y-6 md:space-y-8">
              {isLocked && (
                <div className="p-4 rounded-xl bg-[var(--warn)]/10 border border-[var(--warn-line)]/20 text-[var(--warn)] dark:text-[var(--warn)] flex items-start gap-3">
                  <AlertCircle size={20} className="shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold text-xs uppercase tracking-wider">{tx('journalEntryModal.accountingPeriodSealed')}</p>
                    <p className="text-xs opacity-90 leading-relaxed mt-0.5">
                      {tx('journalEntryModal.dateFallsWithinClosedSealed', { date: formatDate(date), lockDate: formatDate(lockDate) })}
                    </p>
                  </div>
                </div>
              )}

              {/* Meta Info */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 md:gap-6">
                <div className="space-y-2">
                  <label htmlFor="je-date" className="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{tx('accountantQueueView.date')}</label>
                  <input 
                    id="je-date"
                    type="date" 
                    required
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    className="input-field w-full px-4 md:px-5 py-3 md:py-3.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:border-[var(--focus)] focus:bg-[var(--surface)] transition-all font-bold text-[var(--text)]"
                  />
                </div>
                <div className="md:col-span-2 space-y-2 relative">
                  <label htmlFor="je-desc" className="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{tx('journalEntryModal.description')}</label>
                  <input 
                    id="je-desc"
                    type="text" 
                    required
                    value={description}
                    onChange={(e) => handleDescriptionChange(e.target.value)}
                    placeholder={tx('journalEntryModal.eGMonthlyDepreciationAdjustment')}
                    className="input-field w-full px-4 md:px-5 py-3 md:py-3.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:border-[var(--focus)] focus:bg-[var(--surface)] transition-all font-bold text-[var(--text)]"
                  />
                  
                  <AnimatePresence>
                    {suggestion && (
                      <motion.button
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: 10 }}
                        type="button"
                        onClick={() => {
                          const words = description.split(/\s+/);
                           words[words.length - 1] = suggestion;
                           setDescription(words.join(' ') + ' ');
                           setSuggestion(null);
                        }}
                        className="absolute right-4 top-1/2 translate-y-1 py-1 px-3 bg-[var(--brass-soft)] border border-[var(--brass-line)] text-[var(--brass-text)] rounded-lg text-xs font-black uppercase flex items-center gap-2 hover:bg-[var(--brass-soft)]/80 transition-all shadow-lg z-20 cursor-pointer"
                      >
                        <TypeIcon size={10} />
                        {tx('journalEntryModal.didYouMean', { suggestion })}
                      </motion.button>
                    )}
                  </AnimatePresence>
                </div>
                <div className="space-y-2">
                  <label htmlFor="je-ref" className="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{tx('journalEntryModal.referenceOptional')}</label>
                  <input 
                    id="je-ref"
                    type="text" 
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                    placeholder={tx('journalEntryModal.eGJe2026001')}
                    className="input-field w-full px-4 md:px-5 py-3 md:py-3.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:border-[var(--focus)] focus:bg-[var(--surface)] transition-all shadow-sm font-bold text-[var(--text)]"
                  />
                </div>
                
                <div className="space-y-2">
                   <label htmlFor="je-currency" className="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{tx('journalEntryModal.currency')}</label>
                   <select 
                     id="je-currency"
                     value={transactionCurrency}
                     onChange={(e) => starting.pick(e.target.value)}
                     className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:border-[var(--focus)] focus:bg-[var(--surface)] transition-all font-bold appearance-none text-[var(--text)] cursor-pointer"
                   >
                     {currencyChoices.map(cur => (
                       <option key={cur} value={cur}>{cur}</option>
                     ))}
                   </select>
                   <CurrencyDefaultNote current={transactionCurrency} home={baseCurrency} start={starting.start} labels={starting.labels} />
                </div>
                
                {transactionCurrency !== baseCurrency && (
                   <div className="space-y-2">
                     <label htmlFor="je-fx-rate" className="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest">
                       {tx('journalEntryModal.1', { baseCurrency })} {transactionCurrency}
                     </label>
                     <input 
                       id="je-fx-rate"
                       type="number" 
                       step="0.000001"
                       min="0"
                       value={exchangeRate ?? ''}
                       onChange={(e) => { setRateTyped(true); const n = Number.parseFloat(e.target.value); setExchangeRate(Number.isFinite(n) && n > 0 ? n : null); }}
                       placeholder={tx('journalEntryModal.typeRate')}
                       required
                       className="input-field w-full px-4 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:outline-none focus:border-[var(--focus)] focus:bg-[var(--surface)] transition-all font-mono font-bold text-[var(--text)]"
                     />
                     {rateNote && <p className="text-xs text-[var(--muted)]">{rateNote}</p>}
                   </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-sm text-[var(--text)]">
                <label htmlFor="je-auto-reverse" className="flex items-center gap-2 cursor-pointer">
                  <input id="je-auto-reverse" type="checkbox" checked={autoReverse} onChange={e => setAutoReverse(e.target.checked)} />
                  {tx('journalEntryModal.reverseAutomaticallyAccrual')}
                </label>
                <label htmlFor="je-adjusting" className="flex items-center gap-2 cursor-pointer" title={tx('journalEntryModal.accountantsAdjustmentYearEndAudit')}>
                  <input id="je-adjusting" type="checkbox" checked={adjusting} onChange={e => setAdjusting(e.target.checked)} />
                  {tx('journalEntryModal.adjustingEntry')}
                </label>
                {autoReverse && (
                  <label htmlFor="je-reverse-on" className="flex items-center gap-2">
                    <span className="text-[var(--muted)]">{tx('journalEntryModal.on')}</span>
                    <input id="je-reverse-on" type="date" value={reverseOn} min={date || undefined} onChange={e => setReverseOnTyped(e.target.value)}
                      className="input-field px-3 py-1.5 bg-[var(--ink)] border border-[var(--line)] rounded-lg text-[var(--text)]" />
                  </label>
                )}
              </div>

              {(templates.length > 0 || canSaveTemplates) && (
                <div className="flex flex-wrap items-center gap-2 text-sm text-[var(--text)]">
                  {templates.length > 0 && (
                    <label htmlFor="je-template" className="flex items-center gap-2">
                      <span className="text-[var(--muted)]">{tx('journalEntryModal.startFromTemplate')}</span>
                      <select id="je-template" value={templateId} onChange={e => applyTemplate(e.target.value)}
                        className="input-field px-3 py-1.5 bg-[var(--ink)] border border-[var(--line)] rounded-lg text-[var(--text)] cursor-pointer">
                        <option value="">{tx('journalEntryModal.choose')}</option>
                        {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                      </select>
                    </label>
                  )}
                  {chosenTemplate && <span className="text-xs text-[var(--muted)]">{templateSummary(chosenTemplate, c => formatCurrency(c, activeCurrency))}</span>}
                  {chosenTemplate && canSaveTemplates && (
                    <button type="button" onClick={() => void removeTemplate()} disabled={templateBusy} aria-busy={templateBusy} className="text-xs text-[var(--muted)] hover:text-[var(--neg)] cursor-pointer disabled:opacity-50">{templateBusy ? tx('journalEntryModal.savingTemplate') : tx('journalEntryModal.removeTemplate')}</button>
                  )}
                  {canSaveTemplates && (templateName === null ? (
                    <button type="button" onClick={() => setTemplateName(chosenTemplate?.name || description.trim())}
                      className="text-xs font-semibold text-[var(--brass-text)] link-affordance cursor-pointer">{tx('journalEntryModal.saveAsTemplate')}</button>
                  ) : (
                    <span className="flex flex-wrap items-center gap-2">
                      <input aria-label={tx('journalEntryModal.templateName')} value={templateName} maxLength={60} onChange={e => setTemplateName(e.target.value)} placeholder={tx('journalEntryModal.eGMonthlyPayrollAccrual')}
                        dir="auto" className="input-field px-3 py-1.5 bg-[var(--ink)] border border-[var(--line)] rounded-lg text-[var(--text)]" />
                      <button type="button" onClick={() => void saveTemplate()} disabled={!templateName.trim() || templateBusy} aria-busy={templateBusy}
                        className="px-3 py-1.5 text-xs rounded-lg bg-[var(--brass)] text-[var(--ink)] font-bold disabled:opacity-50 cursor-pointer link-affordance">{templateBusy ? tx('journalEntryModal.savingTemplate') : tx('journalEntryModal.saveTemplate')}</button>
                      <button type="button" onClick={() => setTemplateName(null)} className="text-xs text-[var(--muted)] link-affordance cursor-pointer">{tx('journalEntryModal.cancel')}</button>
                      <span className="text-xs text-[var(--muted)]">{tx('journalEntryModal.keepsAccountsAnyAmountsTyped')}</span>
                    </span>
                  ))}
                </div>
              )}

              {/* Lines Table */}
              <DocumentLineEditor
                side="journal"
                lines={lines}
                onChange={setLines}
                createLine={createJournalLine}
                accounts={accounts}
                currency={activeCurrency}
                date={date}
                showDimensions={showDimensions}
                onShowDimensionsChange={setShowDimensions}
                dimensionsShown={dimensionsShown}
                activeDimensions={activeDimensions}
              />

              {/* Validation Status */}
              <div className={cn(
                "p-4 md:p-5 rounded-xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 transition-all duration-300 shadow-sm",
                totals.isBalanced 
                  ? "bg-[var(--pos)]/10 border-[var(--pos)]/30 text-[var(--pos)]" 
                  : "bg-[var(--neg)]/10 border-[var(--neg)]/30/30 text-[var(--neg)]"
              )}>
                <div className="flex items-start sm:items-center gap-3">
                  {totals.isBalanced ? <CheckCircle2 size={22} className="shrink-0 mt-1 sm:mt-0" /> : <AlertCircle size={22} className="shrink-0 mt-1 sm:mt-0" />}
                  <div>
                    <p className="font-bold text-xs uppercase tracking-wider">{totals.isBalanced ? tx('journalEntryModal.topologySyncedBalanced') : tx('journalEntryModal.imbalanceDetected')}</p>
                    <p className="text-xs opacity-90 font-medium mt-0.5">
                      {totals.isBalanced ? tx('journalEntryModal.totalDebitsEqualTotalCredits') : tx('journalEntryModal.dimensionalMismatchDebitsCreditsMust')}
                    </p>
                  </div>
                </div>
                <div className="text-left sm:text-right shrink-0">
                  <p className="text-xs font-bold uppercase tracking-widest opacity-60">{tx('journalEntryModal.delta')}</p>
                  <p className="text-lg font-bold font-mono tracking-tight tabular-nums">{formatCurrency(Math.abs(totals.debit - totals.credit), activeCurrency)}</p>
                </div>
              </div>
              {/* F-8: a likely duplicate of a live entry (a warning; saving still works) */}
              {duplicateEntry && (
                <p role="status" className="p-3 rounded-xl border border-[var(--warn-line)]/30 bg-[var(--warn)]/10 text-xs text-[var(--warn)] dark:text-[var(--warn)]">{duplicateEntryText}</p>
              )}
              {/* Z-12: labels the workspace requires on these accounts (a warning; saving still works) */}
              {labelWarnings.length > 0 && (
                <ul role="status" aria-label={tx('journalEntryModal.requiredLabelsMissing')} className="p-3 rounded-xl border border-[var(--warn-line)]/30 bg-[var(--warn)]/10 text-xs text-[var(--warn)] dark:text-[var(--warn)] space-y-0.5">
                  {labelWarnings.map(w => <li key={w}>{serverAnswer(w)}</li>)}
                </ul>
              )}
              <CustomFieldInputs definitions={journalCustomFields} entityType="journal" values={journalCustomValues} onChange={setJournalCustomValues} />
              {isGuest ? (
                <p className="text-xs text-[var(--muted)]">{tx('journalEntryModal.filesNotSavedSampleCompany')}</p>
              ) : (
                <StagedAttachmentsField
                  inputId="journal-attachments"
                  label={tx('journalEntryModal.filesWorkpapers')}
                  recordNoun={tx('journalEntryModal.journalEntry')}
                  files={stagedFiles}
                  setFiles={setStagedFiles}
                />
              )}
            </form>
            </div>

            {/* Footer Actions */}
            <div className="p-4 md:p-6 border-t border-[var(--line)] bg-[var(--ink)]/30 flex flex-col sm:flex-row gap-3">
              <button 
                type="button"
                onClick={requestClose}
                disabled={savingEntry}
                aria-busy={savingEntry}
                className="py-3 px-4 bg-[var(--surface)] border border-[var(--line)] text-[var(--muted)] rounded-xl font-bold hover:bg-[var(--ink)] hover:text-[var(--text)] transition-all order-2 sm:order-1 sm:flex-1 cursor-pointer text-xs uppercase tracking-wider disabled:opacity-50"
               aria-label={tx('journalEntryModal.discardEntry')}>
                {tx('journalEntryModal.discardEntry')}
              </button>
              <AsyncButton 
                onClick={handleSubmit}
                disabled={!totals.isBalanced || isLocked}
                loadingText={tx('journalEntryModal.committing')}
                className={cn(
                  "py-3 px-4 rounded-xl font-bold transition-all shadow-md order-1 sm:order-2 sm:flex-[2] text-xs uppercase tracking-wider",
                  (totals.isBalanced && !isLocked)
                    ? "bg-[var(--brass)] text-[var(--ink)] hover:opacity-90 cursor-pointer" 
                    : "bg-[var(--surface)] text-[var(--muted)] cursor-not-allowed shadow-none disabled:opacity-100 disabled:bg-[var(--surface)] disabled:text-[var(--muted)]"
                )}
              >
                {isLocked ? tx('journalEntryModal.periodSealed') : tx('journalEntryModal.commitLedger')}
              </AsyncButton>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

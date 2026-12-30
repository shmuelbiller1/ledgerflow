import { useDialog } from '../../hooks/useDialog';
import { ModalShell } from '../ui/ModalShell';
import { RowTable } from '../ui/RowTable';
import React, { useEffect, useId, useRef, useState } from 'react';
import { parseCsvCheckedWithLines } from '../../lib/csv';
import { assertReadableText, mapBankCsvRows } from '../../areas/banking/domain/bankCsvRows';
import { headerSignature, mappingToSaved, savedToMapping } from '../../lib/importColumnMaps';
import type { LedgerState } from '../../stores/useLedgerStore';
import type { ColumnMapping } from '../../lib/importColumnMaps';
import { 
  X, 
  FileText, 
  Check, 
  AlertCircle, 
  Loader2,
  ArrowRight,
  Activity,
  Upload,
  Zap
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { Transaction, ChartAccount, AutoRule, BankStatementLine } from '../../types';
import { aiService } from '../../services/aiService';
import { IntentResolver } from '../../lib/intentResolver';
import { cn, getLocalDateISO, formatDate, formatCurrency, getCurrencyDivisor } from '../../lib/utils';

import { toast } from 'sonner';
import AsyncButton from '../ui/AsyncButton';
import { useAuthStore } from '../../stores/useAuthStore';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { MinHash, AnalyticalMatcher } from '../../lib/algorithms';
import CategoryWhyPopover from '../common/CategoryWhyPopover';
import { Labelled } from '../ui/Labelled';
import { parseQIFStatementWithLines, type QIFDateOrder } from '../../lib/qifParser';
import { parseBAI2StatementWithLines } from '../../lib/bai2Parser';
import { parseOFXStatementWithLines } from '../../lib/ofxParser';
import { parseCamt053ImportWithLines } from '../../lib/camt053Import';
import { parseUsBankCsvWithLines, type UsBankCsvFormat } from '../../areas/banking/domain/usBankCsv';
import { readIsraeliBankCsvWithLines, type IsraeliBankDateOrder } from '../../areas/banking/domain/israeliBankCsv';
import StatementFormatControls from './StatementFormatControls';
import StatementBankAccount from '../../areas/banking/ui/StatementBankAccount';
import { linesHadAlready, openBankAccounts, statementIdentities, type StatementLine } from '../../lib/statementLines';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useLedgerStore } from '../../stores/useLedgerStore';

import { BRAND_NAME } from '../../config/brand';
import { runCommand } from '../../lib/runCommand';
import { reconcileWords } from '../../locales/areas/reconcile';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';
import { receiptInOtherCurrency, receiptInOwnUnits } from '../../lib/receiptIngestion';
function withOccurrenceKeys<T>(items: readonly T[], identity: (item: T) => string) {
  const occurrences = new Map<string, number>();
  return items.map(item => {
    const content = identity(item);
    const occurrence = occurrences.get(content) ?? 0;
    occurrences.set(content, occurrence + 1);
    return { item, key: JSON.stringify([content, occurrence]) };
  });
}

interface StatementImporterProps {
  isOpen: boolean;
  onClose: () => void;
  /** Resolves `false` when nothing was stored: the review then stays open with the selection kept. */
  onImport: (transactions: ParsedTx[]) => void | boolean | Promise<void | boolean>;
  existingTransactions: Transaction[];
  /** F-8: bank lines already in the books, for the duplicate preview. */
  existingBankLines?: BankStatementLine[];
  businessContext: string;
  accounts: ChartAccount[];
  autoRules?: AutoRule[];
  patternCache?: LedgerState['analyticalPatternCache'];
}

type StatementResult = Omit<ParsedTx, 'selected'> & { categorySuggestion?: string };

interface ParsedTx {
  date: string;
  description: string;
  amountCents: number;
  importIdentity?: string;
  bankAccountId?: string;
  /** Filename supplied by the browser, not a verified server fact. */
  importFile?: string;
  /** Physical start line reported by the browser for mapped CSV records. */
  importRow?: number;
  isDuplicate?: boolean;
  duplicateReason?: 'statementImporter.likelyDuplicateReason';
  /** F-8: a row that cannot be imported (missing or unreadable date, description or amount). */
  refuseReason?: 'statementImporter.refuseDate' | 'statementImporter.refuseDescription' | 'statementImporter.refuseAmount';
  selected: boolean;
  hasResolvedEntity?: boolean;
  resolutionScore?: number;
  suggestedAccount?: string;
  suggestedProjectId?: string;
  suggestedProject?: string;
  isLearned?: boolean;
  lines?: Array<{
    description: string;
    amountCents: number;
    quantity?: number;
    unitPriceCents?: number;
    category?: string;
    tags?: string[];
  }>;
}

/** Never keep a staged statement when the person or books change. */
export default function StatementImporter(props: StatementImporterProps) {
  const uid = useAuthStore(s => s.user?.uid);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const scopeVersion = useRef(0);
  const [version, setVersion] = useState(0);
  useEffect(() => useAuthStore.subscribe((next, previous) => {
    if (next.user?.uid !== previous.user?.uid || next.currentWorkspaceId !== previous.currentWorkspaceId) {
      scopeVersion.current += 1;
      setVersion(scopeVersion.current);
    }
  }), []);
  useLedgerCollections('bankLines');
  const storedBankLines = useLedgerStore(s => s.bankLines);
  return <StatementImporterContent key={JSON.stringify([uid, workspaceId, version])} scopeVersion={scopeVersion} {...props} existingBankLines={props.existingBankLines ?? storedBankLines} />;
}

function StatementImporterContent({
  scopeVersion,
  isOpen, 
  onClose, 
  onImport, 
  existingTransactions,
  existingBankLines = [],
  businessContext,
  accounts,
  patternCache
}: StatementImporterProps & { scopeVersion: React.RefObject<number> }) {
  const words = useArea(reconcileWords);
  const importPending = useRef(false); const closeImporter = () => { if (importPending.current) return; onClose(); };
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(closeImporter, isOpen);
  const formId = useId();
  const user = useAuthStore(s => s.user);
  const bookCurrency = useBookCurrency();
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const captureSession = () => {
    const { currentWorkspaceId, user: activeUser } = useAuthStore.getState();
    const versionAtStart = scopeVersion.current;
    return () => mounted.current && scopeVersion.current === versionAtStart && useAuthStore.getState().currentWorkspaceId === currentWorkspaceId
      && useAuthStore.getState().user?.uid === activeUser?.uid;
  };
  const [rawText, setRawText] = useState('');
  const [isParsing, setIsParsing] = useState(false);
  const [parsedTxs, setParsedTxs] = useState<ParsedTx[]>([]);
  const [step, setStep] = useState<'input' | 'mapping' | 'review'>('input');
  const backButtonRef = useRef<HTMLButtonElement>(null);
  // Upload/mapping fields unmount on review; keep keyboard events inside useDialog's boundary.
  useEffect(() => { if (isOpen && step !== 'input') backButtonRef.current?.focus(); }, [isOpen, step]);
  const [csvData, setCsvData] = useState<string[][]>([]);
  const [csvFile, setCsvFile] = useState<string | undefined>();
  const [chosenFileName, setChosenFileName] = useState('');
  const [csvLines, setCsvLines] = useState<number[]>([]);
  const [qifDateOrder, setQifDateOrder] = useState<QIFDateOrder | ''>('');
  const [usBankCsvFormat, setUsBankCsvFormat] = useState<UsBankCsvFormat | ''>('');
  // E-26/E-43: Israeli banks' activity CSVs, chosen deliberately and read by column names only.
  const [israeliBankCsv, setIsraeliBankCsv] = useState(false);
  const [israeliDateOrder, setIsraeliDateOrder] = useState<IsraeliBankDateOrder | ''>('');
  const [fileError, setFileError] = useState('');
  const bankAccounts = openBankAccounts(accounts);
  const [pickedBank, setPickedBank] = useState('');
  const bankAccount = bankAccounts.length === 1 ? bankAccounts[0] : bankAccounts.find(a => a.id === pickedBank);
  // a statement is written in the money of its bank account
  const statementCurrency = bankAccount?.currency || bookCurrency;
  const currencyNow = () => bankAccount?.currency || useAuthStore.getState().getCurrentWorkspace()?.currency || openBooksCurrency();
  const bankMissing = () => {
    if (bankAccount || bankAccounts.length < 2) return false;
    setFileError(words('bankFeedImport.chooseBankAccountStatementBelongs'));
    return true;
  };
  const [mappingError, setMappingError] = useState('');
  const csvHeaders = withOccurrenceKeys(csvData[0] || [], column => column);
  const csvPreview = withOccurrenceKeys(csvData.slice(1, 21), row => JSON.stringify(row));
  const [mapping, setMapping] = useState({ date: -1, description: -1, amount: -1, debit: -1, credit: -1, payee: -1, memo: -1, skipRows: 1 });

  // #101: the shared RFC 4180 reader — only double quotes quote, so "O'Brien" stays one cell, and
  // quoted commas, line breaks and doubled quotes are kept
  // Preserve physical record starts while using the shared strict RFC 4180 reader.
  const parseCsvText = (text: string) => parseCsvCheckedWithLines(text);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (bankMissing()) { e.target.value = ''; return; }

    const sameSession = captureSession();
    setIsParsing(true);
    setFileError(''); setChosenFileName(file.name);
    const loader = toast.loading(words('statementImporter.reading', { name: file.name }));
    // The server accepts at most 200 characters. Omit an unsupported name rather than change it.
    const reportedFile = file.name.trim().length > 0 && file.name.length <= 200 ? file.name : undefined;
    
    try {
      const labels = accounts.map(a => a.name);
      let results: StatementResult[] = [];
      const fileType = file.type;
      const fileName = file.name.toLowerCase();
      
      if (fileName.endsWith('.qif') || fileName.endsWith('.bai') || fileName.endsWith('.bai2') || fileName.endsWith('.ofx') || fileName.endsWith('.qfx') || fileName.endsWith('.xml') || fileName.endsWith('.camt053')) {
        const content = await file.text();
        if (!sameSession()) return;
        assertReadableText(content, file.name);
        const isOfx = fileName.endsWith('.ofx') || fileName.endsWith('.qfx');
        const isCamt = fileName.endsWith('.xml') || fileName.endsWith('.camt053');
        if (fileName.endsWith('.qif') && !qifDateOrder) throw new Error(words('statementImporter.chooseQifDateOrderBefore'));
        const currency = currencyNow();
        if (fileName.endsWith('.qif') && getCurrencyDivisor(currency) !== 100) throw new Error(words('statementImporter.qifImportSupportsTwoDecimal'));
        if ((isOfx || isCamt) && getCurrencyDivisor(currency) !== 100) throw new Error(words('statementImporter.ofxQfxCamt053Import'));
        // B-5: each reader also reports the physical line on which every transaction starts.
        const read = fileName.endsWith('.qif')
          ? parseQIFStatementWithLines(content, qifDateOrder as QIFDateOrder)
          : isOfx ? parseOFXStatementWithLines(content, currency) : isCamt ? parseCamt053ImportWithLines(content, currency) : parseBAI2StatementWithLines(content, currency);
        processResults(read.lines, reportedFile, read.physicalLines);
        toast.success(words('statementImporter.loadedStatementEntriesFromReview', { count: read.lines.length, name: file.name }), { id: loader });
      } else if (israeliBankCsv && (fileName.endsWith('.csv') || fileName.endsWith('.txt'))) {
        // E-26/E-43: the date order is chosen, never inferred; the parser reads columns by header name.
        if (!israeliDateOrder) throw new Error(words('statementImporter.chooseStatementDateOrderBefore'));
        const content = await file.text();
        if (!sameSession()) return;
        const currency = currencyNow();
        if (getCurrencyDivisor(currency) !== 100)
          throw new Error(words('statementImporter.israeliBankCsvImportRequires'));
        const read = readIsraeliBankCsvWithLines(content, israeliDateOrder);
        processResults(read.lines, reportedFile, read.physicalLines);
        const used = [read.columns.date, read.columns.description, read.columns.reference, read.columns.debit, read.columns.credit, read.columns.amount]
          .filter(Boolean).join(' · ');
        toast.success(words('statementImporter.loadedBankEntriesFromColumns', { count: read.lines.length, name: file.name, used }), { id: loader });
      } else if (usBankCsvFormat && (fileName.endsWith('.csv') || fileName.endsWith('.txt'))) {
        // E-27: deliberate bank selection; particularly important for Wells Fargo's headerless export.
        const content = await file.text();
        if (!sameSession()) return;
        const currency = currencyNow();
        if (getCurrencyDivisor(currency) !== 100)
          throw new Error(words('statementImporter.selectedUsBankCsvImport'));
        assertReadableText(content, file.name);
        const read = parseUsBankCsvWithLines(content, usBankCsvFormat);
        processResults(read.lines, reportedFile, read.physicalLines);
        toast.success(words('statementImporter.loadedBankEntriesFromReview', { count: read.lines.length, name: file.name }), { id: loader });
      } else if (fileType.startsWith('image/')) {
        const read = await aiService.parseReceipt(file, undefined, patternCache, labels);
        if (!sameSession()) return;
        const books = currencyNow();
        const result = read && receiptInOwnUnits(read, books);
        if (result && result.currency !== books.toUpperCase()) throw new Error(receiptInOtherCurrency(result.currency, books));
        if (result) {
          results = [{
            date: result.date || getLocalDateISO(),
            description: result.vendorName as string,
            amountCents: result.totalAmountCents,
            categorySuggestion: result.categorySuggestion,
            lines: result.lines || []
          }];
        }
        if (results && results.length > 0) {
          processResults(results as unknown as StatementResult[], reportedFile);
          toast.success(words('statementImporter.extractedRowsFrom', { count: results.length, name: file.name }), { id: loader });
        } else {
          toast.error(words('statementImporter.couldNotReadAnyRows'), { id: loader });
        }
      } else if (fileName.endsWith('.csv') || fileName.endsWith('.txt') || fileType.includes('csv') || fileType.includes('text')) {
        const fileContent = await file.text();
        if (!sameSession()) return;
        assertReadableText(fileContent, file.name);
        const { rows, lines } = parseCsvText(fileContent);
        setMappingError('');
        if (rows.length > 0) {
          setCsvData(rows);
          setCsvLines(lines);
          setCsvFile(reportedFile);
          // Auto detect headers
          const header = rows[0].map(h => h.toLowerCase());
          const dateIdx = header.findIndex(h => h.includes('date') || h.includes('time') || h.includes('posted'));
          const descIdx = header.findIndex(h => h.includes('desc') || h.includes('narrat') || h.includes('payee') || h.includes('title') || h.includes('name') || h.includes('merchant'));
          const amtIdx = header.findIndex(h => h.includes('amount') || h.includes('total') || h.includes('net') || h.includes('sum'));
          const debitIdx = header.findIndex(h => h.includes('debit') || h.includes('withdraw') || h.includes('out'));
          const creditIdx = header.findIndex(h => h.includes('credit') || h.includes('deposit') || h.includes('in'));
          const payeeIdx = header.findIndex(h => h.includes('payee') || h.includes('vendor') || h.includes('party'));
          const memoIdx = header.findIndex(h => h.includes('memo') || h.includes('note') || h.includes('comment'));

          const savedLayout = useAuthStore.getState().getCurrentWorkspace()?.importColumnMaps?.[headerSignature(rows[0])];
          if (savedLayout) {
            setMapping(savedToMapping(savedLayout, rows[0]));
            setStep('mapping');
            toast.success(words('statementImporter.loadedRecordsFromUsingBanks', { count: rows.length - 1, name: file.name }), { id: loader });
            return;
          }
          setMapping({
            date: dateIdx !== -1 ? dateIdx : 0,
            description: descIdx !== -1 ? descIdx : (rows[0].length > 1 ? 1 : 0),
            amount: amtIdx !== -1 ? amtIdx : -1,
            debit: debitIdx !== -1 ? debitIdx : -1,
            credit: creditIdx !== -1 ? creditIdx : -1,
            payee: payeeIdx !== -1 ? payeeIdx : -1,
            memo: memoIdx !== -1 ? memoIdx : -1,
            skipRows: 1
          });

          setStep('mapping');
          toast.success(words('statementImporter.loadedRecordsFromVerifyMapping', { count: rows.length - 1, name: file.name }), { id: loader });
        } else {
          toast.error(words('statementImporter.fileAppearsEmptyUnreadable'), { id: loader });
        }
      } else {
        results = await aiService.parseStatement(file, businessContext, undefined, patternCache, labels) as unknown as StatementResult[];
        if (!sameSession()) return;
        if (results && results.length > 0) {
          processResults(results as unknown as StatementResult[], reportedFile);
          toast.success(words('statementImporter.extractedRowsFrom', { count: results.length, name: file.name }), { id: loader });
        } else {
          toast.error(words('statementImporter.couldNotReadAnyRows'), { id: loader });
        }
      }
    } catch (error) {
      if (!sameSession()) return;
      setChosenFileName('');
      const message = error instanceof Error ? error.message : words('statementImporter.parsingFailure');
      setFileError(message);
      toast.error(message, { id: loader });
      console.error(error);
    } finally {
      if (sameSession()) setIsParsing(false);
      else toast.dismiss(loader);
      e.target.value = '';
    }
  };

  const handleMapColumns = () => {
    // #101 / PREV-6: an empty or unreadable amount is never $0, and the whole file or nothing is
    // imported: a row that cannot be read is named in the message instead of being skipped
    let results: ReturnType<typeof mapBankCsvRows>;
    try {
      // CUR-2: the statement is read with the decimals of its own currency
      results = mapBankCsvRows(csvData, mapping, bankAccount?.currency || (useAuthStore.getState().getCurrentWorkspace()?.currency ?? ''));
    } catch (error) {
      const message = error instanceof Error ? error.message : words('statementImporter.fileCouldNotBeRead');
      setMappingError(message);
      toast.error(message);
      return;
    }
    setMappingError('');
    const lines = csvLines.slice(Math.max(0, Math.trunc(mapping.skipRows ?? 1)));
    // A mapped file is accepted whole or refused whole; never attach rows if correspondence is uncertain.
    processResults(results as unknown as StatementResult[], csvFile, lines.length === results.length ? lines : undefined);
    if (results.length > 0 && csvData[0]) void saveColumnLayout(csvData[0], mapping as ColumnMapping);
  };

  // Remember this bank's column layout (keyed by its header row) for the next import
  const saveColumnLayout = async (header: string[], used: ColumnMapping) => {
    const workspaceId = useAuthStore.getState().currentWorkspaceId;
    if (!workspaceId) return;
    const signature = headerSignature(header);
    const saved = mappingToSaved(used, header);
    try {
      await runCommand({
        path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/import-maps`,
        method: 'POST',
        body: { signature, ...saved },
      });
      const { workspaces, setWorkspaces } = useAuthStore.getState();
      setWorkspaces(workspaces.map(w => (w.id === workspaceId
        ? { ...w, importColumnMaps: { ...(w.importColumnMaps || {}), [signature]: { ...saved, savedAt: new Date().toISOString() } } }
        : w)));
    } catch {
      // Saving the layout is a convenience; the import itself already succeeded
    }
  };

  const handleParse = async () => {
    if (!rawText.trim() || bankMissing()) return;
    // stale-async: as the file paths above, an answer for other books is not staged here
    const sameBooks = captureSession();
    setIsParsing(true);
    try {
      const labels = accounts.map(a => a.name);
      const results = IntentResolver.resolveEntry(rawText, { accounts: accounts.map(a => ({ id: a.id, name: a.name })), ruleCache: patternCache, currency: statementCurrency });
      if (results && results.length > 0) {
        processResults(results as unknown as StatementResult[]);
      } else {
        const fallbackResults = await aiService.parseStatement(rawText, businessContext, undefined, patternCache, labels);
        if (!sameBooks()) return;
        processResults(fallbackResults as unknown as StatementResult[]);
      }
    } catch (error) {
      if (!sameBooks()) return;
      // silent-catch: a failed read used to stop the spinner and say nothing, as if there was nothing to import
      toast.error(words('statementImporter.statementCouldNotBeRead'), {
        description: error instanceof Error && error.message ? words('statementImporter.nothingWasImportedTryAgain', { reason: error.message }) : words('statementImporter.readerDidNotAnswerNothing'),
      });
    } finally {
      if (sameBooks()) setIsParsing(false);
    }
  };

  const processResults = (results: StatementResult[], importFile?: string, importRows?: number[]) => {
    // THE HARD WORK: Layer 2 - Entity Resolution
    const minHash = new MinHash(128, user?.uid || ''); // 128 hashes per signature
    
    const existingSignatures = existingTransactions.map(et => ({
      id: et.id,
      sig: minHash.createSignature(et.description)
    }));
    
    // F-8: reuse the shared statement-line matcher (same account, date, amount and description).
    // Two payments that say the same are two payments: a line is in the books already only as often as they have it.
    const identities = statementIdentities(results.map(tx => ({ date: String(tx.date ?? ''), amountCents: Number(tx.amountCents) || 0, description: String(tx.description ?? '') })));
    const candidates: StatementLine[] = results.map((tx, index) => ({
      date: String(tx.date ?? '').slice(0, 10),
      amountCents: Number(tx.amountCents) || 0,
      description: String(tx.description ?? ''),
      accountId: bankAccount?.id,
      importIdentity: identities[index],
    }));
    const cashIds = new Set(bankAccounts.map(a => a.id));
    const storedLines: StatementLine[] = existingBankLines.map(line => ({
      id: line.id,
      date: line.date,
      amountCents: line.amountCents,
      description: line.description,
      accountId: line.accountId,
      importIdentity: line.importIdentity,
    }));
    // Older transactions may have no lines: only their absolute total is known, so match them by amount
    // either way, the way the importer always did. Transactions with a bank line keep their direction.
    const unsignedLines: StatementLine[] = [];
    existingTransactions.forEach(et => {
      const explicit = (et as Transaction & { bankAccountId?: string }).bankAccountId
        || (typeof et.metadata?.bankAccountId === 'string' ? et.metadata.bankAccountId : undefined);
      const txLines = et.lines || [];
      const bankLine = txLines.find(l => l.accountId === explicit)
        || txLines.find(l => cashIds.has(l.accountId))
        || (bankAccount ? txLines.find(l => l.accountId === bankAccount.id) : undefined);
      if (bankLine) {
        storedLines.push({ id: et.id, date: et.date, amountCents: bankLine.amountCents, description: et.description, accountId: bankLine.accountId });
      } else {
        unsignedLines.push({ id: et.id, date: et.date, amountCents: Math.abs(et.totalAmountCents || 0), description: et.description, accountId: explicit });
      }
    });
    const duplicates = linesHadAlready(candidates, storedLines, true);
    if (unsignedLines.length) {
      const unsignedCandidates = candidates.map(c => ({ ...c, amountCents: Math.abs(c.amountCents || 0) }));
      for (const i of linesHadAlready(unsignedCandidates, unsignedLines, true)) duplicates.add(i);
    }
    const refusalOf = (tx: StatementResult): ParsedTx['refuseReason'] => {
      const date = String(tx.date ?? '').slice(0, 10);
      const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
      if (!dateOk) return 'statementImporter.refuseDate';
      if (!String(tx.description ?? '').trim()) return 'statementImporter.refuseDescription';
      const cents = Number(tx.amountCents);
      if (!Number.isSafeInteger(cents) || cents === 0) return 'statementImporter.refuseAmount';
      return undefined;
    };

    const processed = results.map((tx, index) => {
      const importIdentity = identities[index];
      const refuseReason = refusalOf(tx);
      const isDuplicate = !refuseReason && duplicates.has(index);
      const duplicateReason = isDuplicate ? 'statementImporter.likelyDuplicateReason' as const : undefined;

      // 1. Check Analytical Memory/Cache for learned patterns (Project + Account)
      const learned = AnalyticalMatcher.predict(tx.description, patternCache as Parameters<typeof AnalyticalMatcher.predict>[1]);
      
      const suggestedAccount = learned?.accountName || tx.categorySuggestion || learned?.accountId;
      const suggestedProjectId = learned?.projectId;
      const suggestedProject = learned?.projectName;
      const isLearned = !!learned;

      // Pattern Recognition (Near Duplicate Detection for UI feedback)
      const currentSig = minHash.createSignature(tx.description);
      const similarity = existingSignatures.reduce((max, prev) => {
        const sim = minHash.compare(currentSig, prev.sig);
        return Math.max(max, sim);
      }, 0);

      // Reader output is not provenance; only the selected browser file can supply it.
      const { importFile: _readerFile, importRow: _readerRow, ...entry } = tx as StatementResult & { importRow?: number };
      return {
        ...entry,
        ...(importFile ? { importFile } : {}),
        ...(importRows?.[index] && importRows[index] <= 1_000_000 ? { importRow: importRows[index] } : {}),
        importIdentity,
        isDuplicate,
        duplicateReason,
        refuseReason,
        hasResolvedEntity: isLearned || similarity > 0.85,
        isLearned,
        suggestedAccount,
        suggestedProjectId,
        suggestedProject,
        resolutionScore: isLearned ? (learned?.confidence || 1.0) : similarity,
        selected: !isDuplicate && !refuseReason
      };
    });
    
    setParsedTxs(processed);
    setStep('review');
  };

  const [importing, setImporting] = useState(false);
  const handleImport = async () => {
    if (importing || importPending.current) return; importPending.current = true;
    const toImport = parsedTxs.filter(t => t.selected && !t.refuseReason);
    const sameSession = captureSession();
    setImporting(true);
    let stored: void | boolean;
    try {
      stored = await onImport(bankAccount ? toImport.map(t => ({ ...t, bankAccountId: bankAccount.id })) : toImport);
    } finally { importPending.current = false; if (sameSession()) setImporting(false); }
    // A late completion belongs to the old screen, not a new person's open importer.
    if (!sameSession()) return;
    // #110: close and clear only when the import was stored
    if (stored === false) return;
    onClose();
    setStep('input');
    setRawText(''); setParsedTxs([]); setChosenFileName('');
  };

  const removeChosenFile = () => {
    if (importing) return;
    setChosenFileName(''); setCsvData([]); setCsvFile(undefined); setCsvLines([]); setParsedTxs([]); setFileError(''); setMappingError(''); setStep('input');
  };

  const toggleSelect = (index: number) => {
    setParsedTxs(prev => prev.map((t, i) => i === index && !t.refuseReason ? { ...t, selected: !t.selected } : t));
  };

  const toggleAll = () => {
    const selectable = parsedTxs.filter(t => !t.refuseReason);
    const allSelected = selectable.length > 0 && selectable.every(t => t.selected);
    setParsedTxs(prev => prev.map(t => t.refuseReason ? t : ({ ...t, selected: !allSelected })));
  };
  const rowsToAdd = parsedTxs.filter(t => t.selected && !t.refuseReason).length;
  const rowsRefused = parsedTxs.filter(t => t.refuseReason).length;
  const rowsSkipped = parsedTxs.filter(t => t.isDuplicate && !t.selected).length;

  if (!isOpen) return null;

  return (
    <ModalShell dialogProps={overlayDialogProps} onClose={closeImporter} layer="z-[500]"
      panelClassName="w-full max-w-4xl bg-[var(--surface)] rounded-xl shadow-2xl border border-[var(--line)] overflow-hidden flex flex-col max-h-[90dvh]">
        {/* Header */}
        <div className="p-4 md:p-8 border-b border-[var(--line)] flex items-center justify-between bg-[var(--surface)]">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-[var(--brass-soft)] border border-[var(--brass-line)] rounded-xl flex items-center justify-center text-[var(--brass-text)]">
              <FileText aria-hidden="true" size={24} />
            </div>
            <div>
              <h2 id={overlayTitleId} className="text-2xl font-black text-[var(--text)] tracking-tight">{words('statementImporter.importBankStatement')}</h2>
              <p className="text-xs text-[var(--muted)] font-bold uppercase tracking-wider">{words('statementImporter.reviewEachLineBeforeImporting')}</p>
            </div>
          </div>
          <button aria-label={words('bankFeedImport.close')} onClick={closeImporter} disabled={importing} aria-busy={importing || undefined} className="dialog-close p-2 hover:bg-[var(--ink)] rounded-full transition-all text-[var(--muted)] cursor-pointer disabled:opacity-50"><X aria-hidden="true" size={24} /></button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4 md:p-8" role="region" aria-label={words('statementImporter.importBankStatement')} tabIndex={0}>
          {chosenFileName && step !== 'input' && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--ink)] px-4 py-3 text-sm text-[var(--text)]">
              <span className="min-w-0 truncate" title={chosenFileName}><bdi>{chosenFileName}</bdi></span>
              <button type="button" disabled={importing} aria-busy={importing || undefined} onClick={removeChosenFile} className="btn-tonal min-h-11 shrink-0">
                {words('statementImporter.removeFile')}
              </button>
            </div>
          )}
          <AnimatePresence mode="wait">
            {step === 'input' ? (
              <motion.div 
                key="input"
                initial={{ opacity: 0, x: -20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 20 }}
                className="space-y-6"
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <label htmlFor={`${formId}-statement-text`} className="micro-label">{words('statementImporter.pasteStatementTextUploadStatement')}</label>
                    <div className="flex items-center gap-2">
                      <input 
                        type="file" 
                        id={`${formId}-csv-upload`}
                        accept=".csv,.txt,.qif,.bai,.bai2,.ofx,.qfx,.xml,.camt053"
                        className="hidden" 
                        onChange={handleFileUpload}
                        disabled={isParsing}
                      />
                      <label 
                        htmlFor={`${formId}-csv-upload`}
                        className="flex items-center gap-2 px-4 py-2 bg-[var(--surface)] text-[var(--muted)] rounded-xl text-xs font-medium uppercase tracking-wider hover:bg-[var(--elevated)] transition-all cursor-pointer"
                      >
                        <Upload aria-hidden="true" size={14} />
                        {words('statementImporter.uploadCsvQifBai2Ofx')}
                      </label>
                    </div>
                  </div>
                  <StatementBankAccount accounts={bankAccounts} value={pickedBank} onPick={id => { setPickedBank(id); setFileError(''); }} disabled={isParsing} />
                  <StatementFormatControls
                    disabled={isParsing}
                    qifDateOrder={qifDateOrder}
                    onQifDateOrder={setQifDateOrder}
                    usBankCsvFormat={usBankCsvFormat}
                    onUsBankCsvFormat={setUsBankCsvFormat}
                    israeliBankCsv={israeliBankCsv}
                    onIsraeliBankCsv={setIsraeliBankCsv}
                    israeliDateOrder={israeliDateOrder}
                    onIsraeliDateOrder={setIsraeliDateOrder}
                  />
                  {fileError && <p role="alert" className="text-sm text-[var(--neg)]">{fileError}</p>}
                  <textarea
                    id={`${formId}-statement-text`}
                    value={rawText}
                    onChange={(e) => setRawText(e.target.value)}
                    placeholder={words('statementImporter.pasteRawTextFromYour')}
                    className="input-field w-full h-64 p-6 bg-[var(--surface)] border border-[var(--line)] rounded-2xl font-mono text-sm text-[var(--text)] focus:border-[var(--focus)] outline-none transition-all resize-none"
                  />
                </div>
              </motion.div>
            ) : step === 'mapping' ? (
              <motion.div 
                key="mapping"
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className="space-y-8"
              >
                <div className="p-6 bg-[var(--ink)] border border-[var(--line)] rounded-2xl text-[var(--text)]">
                  <h3 className="text-xl font-black mb-1 uppercase tracking-tight">{words('statementImporter.mapFileColumns')}</h3>
                  <p className="text-xs text-[var(--muted)] font-medium">{words('statementImporter.matchEachColumnYourFile', { product: BRAND_NAME })}</p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  <div className="space-y-3 md:col-span-3">
                    <Labelled labelClassName="micro-label !text-[var(--text)]" label={words('statementImporter.headerRowsSkip')}>
                      <input type="number" min="0" value={mapping.skipRows} onChange={(e) => setMapping({...mapping, skipRows: Number.parseInt(e.target.value) || 0})} className="input-field w-full px-4 py-3 bg-[var(--surface)] border border-[var(--line)] rounded-xl font-bold text-sm text-[var(--text)] outline-none focus:border-[var(--focus)]" />
                    </Labelled>
                  </div>
                  {(['date', 'description', 'amount', 'debit', 'credit', 'payee', 'memo'] as const).map(field => (
                    <div key={field} className="space-y-3">
                      <Labelled labelClassName="micro-label !text-[var(--text)] capitalize" label={<>{words('statementImporter.column', { field })}</>}>
                        <select 
                          value={mapping[field]}
                          onChange={(e) => setMapping({...mapping, [field]: Number.parseInt(e.target.value, 10)})}
                          className="input-field w-full px-4 py-3 bg-[var(--surface)] border border-[var(--line)] rounded-xl font-bold text-sm text-[var(--text)] outline-none focus:border-[var(--focus)] cursor-pointer"
                        >
                          <option value={-1}>{words('statementImporter.selectColumn')}</option>
                          {csvHeaders.map(({ item: col, key }, idx) => (
                            <option key={key} value={idx}>{col || words('statementImporter.column2', { idx: idx + 1 })}</option>
                          ))}
                        </select>
                      </Labelled>
                    </div>
                  ))}
                </div>

                <div className="border border-[var(--line)] rounded-2xl overflow-hidden">
                  <div className="p-4 bg-[var(--surface)] border-b border-[var(--line)]">
                    <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest">{words('statementImporter.dataPreviewFirst20Rows')}</p>
                  </div>
                  <div className="overflow-x-auto" role="region" aria-label={words('statementImporter.statementPreviewTable')} tabIndex={0}>{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
                    <RowTable
                      caption={words('statementImporter.statementPreview')}
                      tableClassName="w-full text-left text-xs min-w-[600px]"
                      headerRowClassName="bg-[var(--ink)] border-b border-[var(--line)]"
                      rows={csvPreview.map(({ item: row, key }) => ({ key, cells: withOccurrenceKeys(row, cell => cell).map(({ item: cell }) => cell) }))}
                      rowKey={row => row.key}
                      columns={[{
                        over: csvHeaders.map((_column, idx) => idx),
                        head: idx => csvHeaders[idx].item || words('statementImporter.col', { idx: idx + 1 }),
                        headClassName: "p-4 font-black text-[var(--text)] truncate max-w-[150px]",
                        className: "p-4 text-[var(--muted)] font-medium truncate max-w-[150px]",
                        cell: (row, idx) => row.cells[idx] ?? '',
                      }]}
                    />
                  </div>
                </div>
              </motion.div>
            ) : (
              <motion.div 
                key="review"
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                className="space-y-6"
              >
                <div className="flex items-center justify-between px-2">
                  <div className="flex items-center gap-4">
                    <button 
                      onClick={toggleAll}
                      className="text-xs font-black text-[var(--brass-text)] uppercase tracking-widest link-affordance"
                     >
                      {parsedTxs.filter(t => !t.refuseReason).length > 0 && parsedTxs.filter(t => !t.refuseReason).every(t => t.selected) ? words('reconciliationView.deselectAll') : words('reconciliationView.selectAll')}
                    </button>
                    <span className="text-xs text-[var(--muted)] font-bold uppercase tracking-widest">
                      {words('statementImporter.selected', { count: parsedTxs.filter(t => t.selected).length })}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-xs font-black text-[var(--neg)] uppercase tracking-widest">
                    <AlertCircle aria-hidden="true" size={12} />
                    {words('statementImporter.potentialDuplicates', { count: parsedTxs.filter(t => t.isDuplicate).length })}
                  </div>
                </div>

                <p role="status" className="px-2 text-xs font-bold text-[var(--muted)]">
                  {words('statementImporter.previewCounts', { added: rowsToAdd, refused: rowsRefused, skipped: rowsSkipped })}
                </p>

                <div className="space-y-2">
                  {withOccurrenceKeys(parsedTxs, tx => JSON.stringify([tx.importIdentity, tx.date, tx.description, tx.amountCents])).map(({ item: tx, key }, idx) => (
                    <div 
                      key={key}
                      className={cn(
                        "p-4 rounded-xl border transition-all flex flex-col gap-3 group bg-[var(--surface)]",
                        tx.selected 
                          ? "border-[var(--brass-line)] shadow-sm" 
                          : "border-[var(--line)] opacity-60 grayscale bg-[var(--surface)]",
                        tx.isDuplicate && tx.selected && "border-[var(--neg)]/30 bg-[var(--neg)]/10"
                      )}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-4">
                          <button type="button"
                            aria-label={words('statementImporter.select', { description: tx.description, date: formatDate(tx.date) })}
                            aria-pressed={tx.selected}
                            disabled={Boolean(tx.refuseReason)}
                            aria-disabled={Boolean(tx.refuseReason) || undefined}
                            onClick={(e) => { e.stopPropagation(); toggleSelect(idx); }}
                            className={cn(
                              "option-state min-h-11 min-w-11 rounded-lg border flex items-center justify-center transition-all cursor-pointer",
                              tx.selected ? "" : "bg-[var(--surface)] border-[var(--line)]"
                            )}
                          >
                            {tx.selected && <Check aria-hidden="true" size={14} />}
                          </button>
                          <div>
                            <div className="flex items-center gap-2 mb-0.5">
                              <p className="text-xs font-mono text-[var(--muted)]">{formatDate(tx.date)}</p>
                              {tx.hasResolvedEntity && (
                                <span className={cn(
                                  "flex items-center gap-1 text-xs font-black px-1.5 py-0.5 rounded border uppercase tracking-tighter",
                                  tx.isLearned ? "text-[var(--brass-text)] bg-[var(--brass-soft)] border-[var(--brass-line)]" : "text-[var(--pos)] bg-[var(--pos)]/10 border-[var(--pos)]/20"
                                )}>
                                  {tx.isLearned ? <Zap aria-hidden="true" size={8} /> : <Activity aria-hidden="true" size={8} />}
                                  {tx.isLearned ? tx.suggestedProject ? words('statementImporter.ruleMemoryProj', { suggestedAccount: (tx.suggestedAccount && ` → ${tx.suggestedAccount}`) ?? '', suggestedProject: tx.suggestedProject }) : words('statementImporter.ruleMemory', { suggestedAccount: (tx.suggestedAccount && ` → ${tx.suggestedAccount}`) ?? '' }) : tx.suggestedProject ? words('statementImporter.patternResolvedProj', { value: Math.round((tx.resolutionScore || 0) * 100), suggestedAccount: (tx.suggestedAccount && ` → ${tx.suggestedAccount}`) ?? '', suggestedProject: tx.suggestedProject }) : words('statementImporter.patternResolved', { value: Math.round((tx.resolutionScore || 0) * 100), suggestedAccount: (tx.suggestedAccount && ` → ${tx.suggestedAccount}`) ?? '' })}
                                </span>
                              )}
                              <CategoryWhyPopover 
                                description={tx.description}
                                accountName={tx.suggestedAccount}
                              />
                            </div>
                            <p className="text-sm font-bold text-[var(--text)]">{tx.description}</p>
                            {tx.isDuplicate && tx.duplicateReason && (
                              <p className="text-xs font-medium text-[var(--neg)]">{words(tx.duplicateReason)}</p>
                            )}
                            {tx.refuseReason && (
                              <p className="text-xs font-medium text-[var(--neg)]">{words('statementImporter.willBeRefused')}: {words(tx.refuseReason)}</p>
                            )}
                          </div>
                        </div>
                        <div className="text-right">
                          <p className={cn(
                            "text-sm font-black mono-value",
                            tx.amountCents > 0 ? "text-[var(--pos)]" : "text-[var(--text)]"
                          )}>
                            {tx.amountCents > 0 ? '+' : ''}{formatCurrency(tx.amountCents, statementCurrency)}
                          </p>
                          {tx.isDuplicate && (
                            <span className="text-xs font-black text-[var(--neg)] uppercase tracking-tighter">{words('statementImporter.duplicateDetected')}</span>
                          )}
                        </div>
                      </div>

                      {/* Sub-item Drilldown */}
                      {tx.lines && tx.lines.length > 1 && (
                        <div className="mt-2 pt-2 border-t border-[var(--line)] space-y-1.5 pl-10">
                          {withOccurrenceKeys(tx.lines, item => JSON.stringify([item.description, item.amountCents, item.quantity, item.unitPriceCents, item.category])).map(({ item, key }) => (
                            <div key={key} className="flex items-center justify-between group/item">
                              <div className="flex flex-col">
                                <p className="text-xs font-medium text-[var(--muted)] group-hover/item:text-[var(--text)] transition-colors">
                                  {item.description}
                                  {item.quantity && item.quantity > 1 && (
                                    <span className="ml-2 text-xs text-[var(--muted)] font-bold px-1 py-0.5 bg-[var(--surface)] rounded border border-[var(--line)]">
                                      {words('statementImporter.units', { price: formatCurrency((item.unitPriceCents || 0), statementCurrency), quantity: item.quantity })}
                                    </span>
                                  )}
                                </p>
                                {item.category && item.category !== tx.suggestedAccount && (
                                  <span className="text-xs text-[var(--brass-text)] font-medium uppercase tracking-wider">{item.category}</span>
                                )}
                              </div>
                              <p className="text-xs font-mono font-bold text-[var(--muted)] tabular-nums">
                                {formatCurrency((item.amountCents || 0), statementCurrency)}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          {step === 'mapping' && mappingError && <p role="alert" className="mt-4 text-sm text-[var(--neg)]">{mappingError}</p>}
        </div>

        {/* Footer */}
        <div className="p-4 md:p-6 border-t border-[var(--line)] bg-[var(--ink)] flex items-center justify-between">
          {step !== 'input' ? (
            <button 
              ref={backButtonRef}
              onClick={() => setStep('input')}
              disabled={importing} aria-busy={importing || undefined}
              className="px-5 py-2.5 text-[var(--muted)] font-bold hover:text-[var(--text)] transition-all cursor-pointer text-xs uppercase tracking-wider disabled:opacity-50"
            >
              {words('statementImporter.backInput')}
            </button>
          ) : (
            <div />
          )}
          
          <div className="flex items-center gap-4">
            {step === 'input' ? (
              <button 
                onClick={handleParse}
                disabled={isParsing || !rawText.trim()} aria-busy={isParsing || undefined}
                className="px-8 py-3 bg-[var(--brass)] text-[var(--ink)] rounded-xl font-bold hover:opacity-90 transition-all flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed shadow-md text-xs uppercase tracking-wider cursor-pointer"
               >
                {isParsing ? <Loader2 aria-hidden="true" className="animate-spin" size={16} /> : <ArrowRight aria-hidden="true" size={16} />}
                {isParsing ? words('statementImporter.readingFile') : words('statementImporter.parseStatement')}
              </button>
            ) : step === 'mapping' ? (
              <button 
                onClick={handleMapColumns}
                className="px-8 py-3 bg-[var(--brass)] text-[var(--ink)] rounded-xl font-bold hover:opacity-90 transition-all flex items-center gap-2 shadow-md text-xs uppercase tracking-wider cursor-pointer"
               aria-label={words('statementImporter.reviewContinue')}>
                <ArrowRight aria-hidden="true" size={16} />
                {words('statementImporter.reviewContinue')}
              </button>
            ) : (
              <AsyncButton 
                onClick={handleImport}
                loadingText={words('statementImporter.importing')}
                className="px-8 py-3 bg-[var(--brass)] text-[var(--ink)] rounded-xl font-bold hover:opacity-90 transition-all flex items-center gap-2 shadow-md text-xs uppercase tracking-wider cursor-pointer"
              >
                <Check aria-hidden="true" size={16} />
                {words('statementImporter.importEntries', { count: rowsToAdd })}
              </AsyncButton>
            )}
          </div>
        </div>
    </ModalShell>
  );
}

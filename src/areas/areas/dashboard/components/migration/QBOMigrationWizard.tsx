import { formatMoney } from '../../lib/moneyFormat';
import { bookedEntry, entriesByAccount, migrationTotals, readMigrationTable, type DateOrder, type MigrationEntry, type MigrationFile, type MigrationProblem } from '../../areas/accounting/domain/migrationFile';
import { parseAccountType } from '../../lib/recordImport';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useDialog } from '../../hooks/useDialog';
import { useState, useMemo, useRef } from 'react';
import { useDropzone } from 'react-dropzone';
import { toast } from 'sonner';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { ChartAccount } from '../../types';
import { parseExcelToRows } from '../../lib/excelExport';
import { parseCsvChecked } from '../../lib/csv';
import { QBOMigrationWizardView } from './QBOMigrationWizardView';
import { BRAND_NAME } from '../../config/brand';
import { runCommand } from '../../lib/runCommand';
import { hasRoleAtLeast, useCurrentRole } from '../../hooks/useCurrentRole';
import { migrationWords } from '../../locales/areas/migration';
import { useArea } from '../../locales/useArea';
function withOccurrenceKeys<T>(items: readonly T[], identity: (item: T) => string) {
  const occurrences = new Map<string, number>();
  return items.map(item => {
    const content = identity(item);
    const occurrence = occurrences.get(content) ?? 0;
    occurrences.set(content, occurrence + 1);
    return { item, key: JSON.stringify([content, occurrence]) };
  });
}

interface AccountMapping {
  qbAccount: string;
  txCount: number;
  detectedType: 'asset' | 'liability' | 'equity' | 'income' | 'expense';
  targetAccountId: string; // Existing account ID or '__create_new__'
  targetAccountName: string;
}

/** What is wrong with a row, in words. */
function problemWords(words: typeof migrationWords.t, problem: MigrationProblem, currency: string): string {
  const { row } = problem;
  switch (problem.code) {
    case 'date': return words('qBOMigrationWizard.problemDate', { row, date: problem.text ?? '' });
    case 'dateMissing': return words('qBOMigrationWizard.problemDateMissing', { row });
    case 'amount': return words('qBOMigrationWizard.problemAmount', { row });
    case 'bothSides': return words('qBOMigrationWizard.problemBothSides', { row });
    case 'account': return words('qBOMigrationWizard.problemAccount', { row });
    case 'otherSide': return words('qBOMigrationWizard.problemOtherSide', { row });
    case 'unbalanced': return words('qBOMigrationWizard.problemUnbalanced', { row, amount: formatMoney(Math.abs(problem.cents ?? 0), currency) });
    case 'needsDebitCredit': return words('qBOMigrationWizard.problemNeedsDebitCredit');
    case 'mixedDates': return words('qBOMigrationWizard.problemMixedDates');
  }
}

/** The kind of account its name suggests; the person can change it before anything is made. */
function kindFromName(name: string): AccountMapping['detectedType'] {
  const lower = name.toLowerCase(), has = (...parts: string[]) => parts.some(part => lower.includes(part));
  if (has('payable', 'credit card', 'loan', 'liability', 'deposits from', 'unearned', 'deferred')) return 'liability';
  if (has('expense', 'cost of', 'income tax')) return 'expense';
  if (has('cash', 'checking', 'savings', 'bank', 'asset', 'receivable', 'inventory', 'undeposited', 'prepaid', 'equipment', 'vehicle', 'furniture')) return 'asset';
  if (has('tax')) return 'liability';
  if (has('equity', 'retained', 'capital', 'drawing', 'owner')) return 'equity';
  if (has('sales', 'revenue', 'income', 'fees earned')) return 'income';
  return 'expense';
}

/** A row's Class and Location, as labels of its line (AI #5 batch, 7 Dec). */
const qbLabelPicks = (row: { class?: string; location?: string }) => [{ label: migrationWords.t('qBOMigrationWizard.class'), value: row.class ?? '' }, { label: migrationWords.t('qBOMigrationWizard.location'), value: row.location ?? '' }];


function useQBOMigrationWizardModel({ isOpen, onClose, labelsIo }: {
  isOpen: boolean; onClose: () => void;
  /** Injected by tests: where the Class/Location labels are read from and written to. */
  labelsIo?: Pick<import('../../lib/importLineLabels').ImportLabelsOptions, 'readSaved' | 'writes'>;
}) {
  const words = useArea(migrationWords);
  const processingRef = useRef(false);
  const closeWizard = () => { if (processingRef.current) return; onClose(); };
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(closeWizard, isOpen);
  const [step, setStep] = useState(1);
  const [isProcessing, setIsProcessing] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [parsedRows, setParsedRows] = useState<MigrationEntry[]>([]);
  // the file as read, kept so that another order of day and month reads it again
  const [readFile, setReadFile] = useState<{ table: unknown[][]; order: DateOrder; facts: Pick<MigrationFile, 'listedTwice' | 'openingRows' | 'datesAmbiguous'> } | null>(null);
  // the file is read in the books' own decimals: yen has none, dinars three
  const bookCurrency = useBookCurrency();
  const [accountMappings, setAccountMappings] = useState<AccountMapping[]>([]);
  // J-11 (#903): a read is tied to the file it started for. `readSeq` numbers every picked file, so a
  // slow read of a replaced file can never land its rows on the screen; the active reader is aborted
  // when its file is replaced. A refused file shows `readError` in the dialog with retry guidance —
  // not only a toast — and leaves nothing from earlier files actionable.
  const [readError, setReadError] = useState<string | null>(null);
  const [isReading, setIsReading] = useState(false);
  const readSeqRef = useRef(0);
  const activeReaderRef = useRef<FileReader | null>(null);

  const accounts = useLedgerStore(s => s.accounts) || [];
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId) || 'default';
  const user = useAuthStore(s => s.user);
  const role = useCurrentRole();
  const { addEntity } = useEntityOperations();

  // J-11 (#903): a refused read clears every earlier result and says what to do next, in the dialog.
  // A failure — including a rejected drop — also supersedes whatever read is in flight: the file
  // generation is bumped and the reader aborted so a slow read cannot land afterwards and resurrect
  // its rows under the new file's name (edge case found in PR #1036 review).
  const failRead = (message: string, seq?: number) => {
    if (seq !== undefined && seq !== readSeqRef.current) return;
    readSeqRef.current += 1;
    activeReaderRef.current?.abort();
    activeReaderRef.current = null;
    setParsedRows([]);
    setReadFile(null);
    setAccountMappings([]);
    setReadError(message);
    setIsReading(false);
  };

  /** Reads the entries out of the file's rows; a file with anything unclear in it is refused with the rows named. */
  const takeTable = (table: unknown[][], order: DateOrder | undefined, seq: number) => {
    const read = readMigrationTable(table, bookCurrency, order);
    if (read.problems.length > 0) {
      const named = read.problems.slice(0, 5).map(problem => problemWords(words, problem, bookCurrency));
      const more = read.problems.length - named.length;
      failRead([...named, ...(more > 0 ? [words('qBOMigrationWizard.moreProblems', { count: more })] : [])].join(' '), seq);
      return;
    }
    if (read.entries.length === 0) {
      failRead(words('qBOMigrationWizard.noValidTransactionRowsFound'), seq);
      return;
    }
    const mappings: AccountMapping[] = [...entriesByAccount(read.entries)].map(([qbAccount, txCount]) => {
      const lower = qbAccount.toLowerCase();
      const match = accounts.find(a => a.name.toLowerCase() === lower || (a.code && [a.code, `${a.code} ${a.name}`, `${a.code} · ${a.name}`, `${a.code} - ${a.name}`].some(said => said.toLowerCase() === lower)));
      return {
        qbAccount, txCount,
        detectedType: match?.type as AccountMapping['detectedType'] | undefined ?? parseAccountType(read.accountTypes[qbAccount] ?? '')?.type as AccountMapping['detectedType'] | undefined ?? kindFromName(qbAccount),
        targetAccountId: match ? match.id : '__create_new__',
        targetAccountName: match ? match.name : qbAccount,
      };
    });
    setParsedRows(read.entries);
    setReadFile({ table, order: order ?? 'month', facts: { listedTwice: read.listedTwice, openingRows: read.openingRows, datesAmbiguous: read.datesAmbiguous } });
    setAccountMappings(mappings);
    setReadError(null);
    setIsReading(false);
    toast.success(words('qBOMigrationWizard.parsedTransactionsAccounts', { count: read.entries.length, count2: mappings.length }));
  };
  const chooseDateOrder = (order: DateOrder) => { if (readFile) takeTable(readFile.table, order, readSeqRef.current); };

  // Helper to parse file into rows. `seq` is the read's file generation: everything it sets is
  // discarded if the person picked another file while this read was in flight (#903).
  const parseSpreadsheetData = async (data: ArrayBuffer | string, _fileName: string, seq: number) => {
    if (seq !== readSeqRef.current) return;
    try {
      let json: unknown[][] = [];

      if (typeof data === 'string') {
        // J-2 (Agent #11): use the shared reader (src/lib/csv.ts) that every other import uses.
        // The hand-rolled version this replaced split on line breaks before looking at quotes, so a
        // memo containing a line break shifted every later column, a doubled quote was deleted, and
        // a European semicolon export arrived as one column. It also refused a truncated file
        // silently; parseCsvChecked reports it instead.
        json = parseCsvChecked(data);
      } else {
        const excelRows = await parseExcelToRows(data as ArrayBuffer);
        // J-11 (#903): the workbook read is async; if the file was replaced meanwhile, stop here.
        if (seq !== readSeqRef.current) return;
        json.push(...excelRows);
      }

      if (json.length === 0) {
        failRead(words('qBOMigrationWizard.selectedFileAppearsBeEmpty'), seq);
        return;
      }

      // J-11 (#903): a replaced file's late parse never arms the new draft.
      if (seq !== readSeqRef.current) return;
      takeTable(json, undefined, seq);
    } catch (err) {
      console.error('File parsing error:', err);
      failRead(words('qBOMigrationWizard.couldNotReadFileChoose', { message: (err as Error).message || words('qBOMigrationWizard.unknownError') }), seq);
    }
  };

  // J-11 (#903): everything the picker shows comes from the chosen file. Earlier rows and mappings are
  // cleared the moment a file is picked, the format is detected from the file's name and bytes (never
  // from the read method — the old code sent every file to the workbook reader and a CSV failed as
  // "is this a zip file?"), a refused file says what to do in the dialog, and a slow read of a
  // replaced file can never arm the new draft.
  const handleFiles = (acceptedFiles: File[]) => {
    if (acceptedFiles.length === 0) return;
    const selectedFile = acceptedFiles[0];
    const seq = readSeqRef.current + 1;
    readSeqRef.current = seq;
    activeReaderRef.current?.abort();
    activeReaderRef.current = null;
    setFile(selectedFile);
    setParsedRows([]);
    setReadFile(null);
    setAccountMappings([]);
    setReadError(null);
    setIsReading(true);
    const reader = new FileReader();
    activeReaderRef.current = reader;
    reader.onerror = () => {
      failRead(words('qBOMigrationWizard.couldNotBeReadChoose', { name: selectedFile.name }), seq);
    };
    reader.onabort = () => { /* superseded by a newer pick (#903); that read owns the screen now */ };
    reader.onload = (e) => {
      // J-11 (#903): a slow read of a replaced file never arms the new draft.
      if (seq !== readSeqRef.current) return;
      const buf = e.target?.result as ArrayBuffer | null;
      if (!buf || buf.byteLength === 0) {
        failRead(words('qBOMigrationWizard.appearsBeEmptyChooseQuickbooks', { name: selectedFile.name }), seq);
        return;
      }
      // Explicit format detection (#903): zip bytes are a workbook whatever the name says (and a
      // workbook renamed .csv still opens); everything else is text for the shared CSV reader, which
      // refuses genuinely unsupported input out loud instead of guessing.
      const head = new Uint8Array(buf.slice(0, 2));
      const isZip = head[0] === 0x50 && head[1] === 0x4b;
      const asWorkbook = isZip || /\.xlsx$/i.test(selectedFile.name);
      void parseSpreadsheetData(asWorkbook ? buf : new TextDecoder('utf-8').decode(buf), selectedFile.name, seq);
    };
    reader.readAsArrayBuffer(selectedFile);
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    // J-4 (Agent #11): `.xls` is NOT accepted. The workbook reader is ExcelJS (parseExcelToRows), which
    // reads .xlsx and cannot read the legacy BIFF .xls format, but the screen used to advertise .xls and
    // then fail with a raw parse error. `.xls` files are refused here with a readable message instead.
    accept: {
      'text/csv': ['.csv'],
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
    },
    maxFiles: 1,
    onDropRejected: () => {
      const message = words('qBOMigrationWizard.fileTypeCannotBeRead');
      toast.error(message);
      // J-11 (#903): a refused pick is a visible refusal — nothing from an earlier file stays actionable.
      failRead(message);
    },
    onDrop: (acceptedFiles) => {
      handleFiles(acceptedFiles);
    }
  });

  // Sample data generator for quick test
  const handleLoadSampleQBO = () => {
    const sampleCSV = `Date,Transaction Type,Num,Name,Memo/Description,Account,Split,Debit,Credit,Amount
2026-01-05,Check,1042,Apex Office Supplies,Desk monitors and furniture,Operating Cash,Office Expenses,,2450.00,-2450.00
2026-01-08,Deposit,DEP-01,Acme Corp,Monthly Consulting Retainer,Operating Cash,Primary Revenue,15000.00,,15000.00
2026-01-12,Bill Payment,BP-88,AWS Cloud Hosting,Monthly Cloud Cluster,Operating Cash,Hosting & Cloud Ops,,3240.50,-3240.50
2026-01-15,Deposit,DEP-02,Starlight Media,Campaign Design Project,Operating Cash,Primary Revenue,8500.00,,8500.00
2026-01-18,Expense,CC-901,Delta Airlines,Executive travel summit,Credit Card,Travel & Lodging,,1120.00,-1120.00
2026-01-22,Check,1043,WeWork Global,Office rent Q1,Operating Cash,Rent & Facilities,,4500.00,-4500.00
2026-01-25,Deposit,DEP-03,Vortex AI,Algorithm License,Operating Cash,Software Licenses,12000.00,,12000.00
2026-01-28,Expense,CC-902,Google Ads,Search engine acquisition,Credit Card,Marketing,,2800.00,-2800.00
2026-02-02,Deposit,DEP-04,Summit Partners,Quarterly Advisory,Operating Cash,Primary Revenue,18000.00,,18000.00
2026-02-08,Check,1044,Gusto Payroll,Bi-weekly payroll settlement,Operating Cash,Payroll & Salaries,,9800.00,-9800.00`;

    const blob = new Blob([sampleCSV], { type: 'text/csv' });
    const sampleFile = new File([blob], 'QuickBooks_General_Ledger_Export.csv', { type: 'text/csv' });
    // J-11 (#903): the sample is a pick like any other — it replaces whatever was in flight.
    const seq = readSeqRef.current + 1;
    readSeqRef.current = seq;
    activeReaderRef.current?.abort();
    activeReaderRef.current = null;
    setFile(sampleFile);
    setParsedRows([]);
    setReadFile(null);
    setAccountMappings([]);
    setReadError(null);
    setIsReading(true);
    void parseSpreadsheetData(sampleCSV, sampleFile.name, seq);
  };

  // Summary Metrics for Step 3
  const metrics = useMemo(() => {
    const { debitCents: totalDebitCents, creditCents: totalCreditCents } = migrationTotals(parsedRows);

    return {
      txCount: parsedRows.length,
      accountCount: accountMappings.length,
      totalDebitCents,
      totalCreditCents,
      netCents: totalDebitCents - totalCreditCents,
      isBalanced: Math.abs(totalDebitCents - totalCreditCents) === 0
    };
  }, [parsedRows, accountMappings]);

  const handleNext = async () => {
    if (step === 1) {
      if (parsedRows.length === 0) {
        toast.error(words('qBOMigrationWizard.pleaseUploadValidQuickbooksExport'));
        return;
      }
      setStep(2);
      return;
    }

    if (step === 2) {
      setStep(3);
      return;
    }

    if (step === 3) {
      if (processingRef.current) return;
      processingRef.current = true;
      setIsProcessing(true);
      try {
        // #904 (src/lib/migrationImport.ts), loaded when an import runs: the app's first chunk has a size budget
        const mi = await import('../../lib/migrationImport');
        // #904: the whole file is checked before anything (accounts included) is written
        const workspace = useAuthStore.getState().workspaces.find(w => w.id === currentWorkspaceId);
        const problems = mi.migrationPreflight(parsedRows, workspace as never, user?.uid || '');
        if (problems.length > 0) {
          toast.error(mi.preflightMessage(problems));
          setIsProcessing(false);
          return;
        }
        // #904 (Gitar on #974): each entry's id comes from its own row, so a retry (also of a corrected file)
        // keeps the ids of rows already saved; those are left out below and the server refuses them anyway
        const rowIds = await mi.migrationRowIds(currentWorkspaceId, parsedRows);
        // AI #5 (7 Dec): QuickBooks Class and Location become labels on each line. The books get the values they
        // lack before any account or entry is written; a name that cannot be used stops the import here.
        const ll = await import('../../lib/importLineLabels');
        const labels = await ll.prepareImportLabels(currentWorkspaceId,
          ll.lineLabelRows(parsedRows.flatMap(({ fileRow, lines }) => lines.map(line => ({ row: fileRow, picks: qbLabelPicks(line) })))),
          { canAddLabelType: hasRoleAtLeast(role, 'accountant'), ...labelsIo });
        // 1. Create missing accounts in chartAccounts with type-based GAAP numbering
        const createdAccountMap: Record<string, string> = {};
        const updatedAccounts = [...accounts];
        const assignedCodes = new Set<string>();

        const getNextCode = (type: string): string => {
          let base: number;
          if (type === 'asset') base = 1000;
          else if (type === 'liability') base = 2000;
          else if (type === 'equity') base = 3000;
          else if (type === 'income') base = 4000;
          else base = 5000;

          const used = new Set(
            updatedAccounts
              .map(a => Number.parseInt(a.code, 10))
              .concat(Array.from(assignedCodes).map(c => Number.parseInt(c, 10)))
              .filter(n => !Number.isNaN(n))
          );
          let candidate = base;
          while (used.has(candidate)) {
            candidate += 10;
          }
          assignedCodes.add(String(candidate));
          return String(candidate);
        };

        // PREV-0 (write-in-loop): an account that could not be created stops the import before any entry,
        // or its rows would be posted to the cash account instead (accounts already made are reused on retry)
        const notCreated: string[] = [];
        for (const mapping of accountMappings) {
          const reuse = mi.reusableAccountId(updatedAccounts, mapping);
          if (reuse) {
            createdAccountMap[mapping.qbAccount] = reuse;
          } else if (mapping.targetAccountId === '__create_new__') {
            const newAccCode = getNextCode(mapping.detectedType);
            const newAcc: Omit<ChartAccount, 'id'> = {
              uid: user?.uid || 'system',
              workspaceId: currentWorkspaceId,
              code: newAccCode,
              name: mapping.qbAccount,
              type: mapping.detectedType,
              balanceCents: 0
            };
            const created = await addEntity('chartAccounts', newAcc);
            if (created && created.id) {
              createdAccountMap[mapping.qbAccount] = created.id;
              updatedAccounts.push({ ...newAcc, id: created.id } as ChartAccount);
            } else {
              notCreated.push(mapping.qbAccount);
            }
          } else {
            createdAccountMap[mapping.qbAccount] = mapping.targetAccountId;
          }
        }
        if (notCreated.length > 0) {
          toast.error(words(notCreated.length === 1 ? 'qBOMigrationWizard.accountCouldNotBeCreated' : 'qBOMigrationWizard.theseAccountsCouldNotBe', { notCreated: notCreated.join(', ') }));
          setIsProcessing(false);
          return;
        }

        // 2. Prepare atomic double-entry transactions
        const txList: import("../../types").Transaction[] = [];
        const accountById = new Map(updatedAccounts.map(a => [a.id, a]));

        for (const [rowIndex, row] of parsedRows.entries()) {
          const booked = bookedEntry(row, name => {
            const accountId = createdAccountMap[name];
            return { accountId, accountName: accountById.get(accountId)?.name || name };
          }, line => ll.lineLabels(labels.plan, qbLabelPicks(line)));

          const newTx: import("../../types").Transaction = {
            id: rowIds[rowIndex],
            uid: user?.uid || 'system',
            workspaceId: currentWorkspaceId,
            ...booked,
            // the amounts above were read in the books' decimals, so they are the books' currency
            currency: bookCurrency,
            status: 'completed',
            type: 'actual',
            // #904: no client time in the body, so an unchanged retry is the same request (the server stamps createdAt)
            metadata: {
              importedFrom: 'ledger-file',
              originalRef: row.num
            }
          };

          txList.push(newTx);
        }

        // 3. Batch import via authoritative server API endpoint with chunking (C-2: no silent client fallback)
        const token = await user?.getIdToken();
        if (!token) {
          throw new Error(words('qBOMigrationWizard.authenticationRequiredImportLedgerTransactions'));
        }
        const BATCH_SIZE = 50;

        // rows already saved are left out; each chunk's key follows what it sends
        const savedIds = new Set(useLedgerStore.getState().transactions.map(t => t.id));
        // chunk by chunk on purpose (#904 resumable import): every chunk has a stable key, a retry resumes,
        // and a refusal stops with an error, never a success message
        const sendChunk = (entries: typeof txList, key: string) => runCommand({
          path: '/api/v1/transactions/bulk',
          method: 'POST',
          headers: { 'Idempotency-Key': `qbo_${key}` },
          body: { transactions: entries, workspaceId: currentWorkspaceId },
        });
        const alreadyThere = (e: unknown) => /already exists/i.test((e as Error)?.message || '');
        let skipped = txList.filter(t => savedIds.has(t.id)).length;
        for (const { key: chunkKey, chunk } of await mi.migrationChunks(currentWorkspaceId, txList, savedIds, BATCH_SIZE)) {
          try {
            await sendChunk(chunk, chunkKey);
          } catch (err) {
            if (!alreadyThere(err)) throw err;
            // Codex on #974: this browser's list of entries is not the whole book, so a chunk can hold rows an
            // earlier attempt saved; they are sent one at a time and only the ones already there are skipped
            for (const entry of chunk) {
              try { await sendChunk([entry], await mi.contentKey([currentWorkspaceId, [entry]])); }
              catch (one) { if (!alreadyThere(one)) throw one; skipped += 1; }
            }
          }
        }

        // rows matching one already in the books are skipped, and said so (Codex on #974: never silently)
        if (skipped > 0) toast.message?.(words('qBOMigrationWizard.rowSWereAlreadyImported', { skipped }));
        toast.success(labels.summary ? words('qBOMigrationWizard.successfullyMigratedTransactionsIntoLabels', { count: parsedRows.length - skipped, product: BRAND_NAME, summary: labels.summary }) : words('qBOMigrationWizard.successfullyMigratedTransactionsInto', { count: parsedRows.length - skipped, product: BRAND_NAME }));
        setIsProcessing(false);
        onClose();
      } catch (err) {
        console.error('Migration commit error:', (err as Error)?.message || 'unknown');
        toast.error(words('qBOMigrationWizard.failedCommitMigration', { message: (err as Error).message || words('qBOMigrationWizard.unknownError2') }));
      } finally {
        processingRef.current = false;
        setIsProcessing(false);
      }
    }
  };

  if (!isOpen) return null;

  return { readFile, chooseDateOrder, bookCurrency, onClose: closeWizard, withOccurrenceKeys, overlayDialogProps, overlayTitleId, step, setStep, isProcessing, file, readError, isReading, parsedRows, accountMappings, setAccountMappings, accounts, getRootProps, getInputProps, isDragActive, handleLoadSampleQBO, metrics, handleNext };
}

export type QBOMigrationWizardModel = NonNullable<ReturnType<typeof useQBOMigrationWizardModel>>;

export default function QBOMigrationWizard(props: Parameters<typeof useQBOMigrationWizardModel>[0]) {
  const model = useQBOMigrationWizardModel(props);
  return model ? <QBOMigrationWizardView {...model} /> : null;
}

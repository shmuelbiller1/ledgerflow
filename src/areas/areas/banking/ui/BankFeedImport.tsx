import { RowTable } from '../../../components/ui/RowTable';
import { syncAllSteps, type BankSyncAnswer } from '../domain/bankSyncSteps';
import { runCommand, ServerCommandError } from '../../../lib/runCommand';
import { refusalCodeOf } from '../../../lib/refusalCodes';
import { useDialog } from '../../../hooks/useDialog';
import React, { useState, useCallback } from 'react';
import { useDropzone } from 'react-dropzone';
import { Upload, Check, AlertCircle, Loader2, ArrowRight } from 'lucide-react';
import { motion } from 'motion/react';
import { Transaction, ChartAccount, AutoRule } from '../../../types';
import { suggestFromRules } from '../domain/bankRules';
import { cn, reportError, OperationType, formatCurrency, formatDate } from '../../../lib/utils';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { toast } from 'sonner';
import { collection, getDocs, query, where, limit } from '../../../lib/db/firestore';
import { db } from '../../../firebase';
import { MatchingEngine } from '../../../lib/MatchingEngine';
import { generateImportIdentity } from '../../../lib/algorithms';
import { isPostable } from '../../../lib/txFilters';
import CategoryWhyPopover from '../../../components/common/CategoryWhyPopover';
import PlaidConnectButton from './PlaidConnectButton';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { reconcileWords } from '../../../locales/areas/reconcile';
import { useArea } from '../../../locales/useArea';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { useUIStore } from '../../../stores/useUIStore';
import { translateScreenString } from '../../../lib/i18n/screenTranslations';

interface BankFeedRow {
  id: string; date: string; description: string; amountCents: number; category?: string; accountId?: string; confidence?: number; matchSource?: string; dimensions?: Record<string, string>;
}

/**
 * #1316 M2 / #1319: how `03/04/2026` is read. The server (logsUploadRoutes.ts, PR-033) reads it month-first unless told
 * otherwise, so a day-first statement was booked on the wrong day without a word. `auto` decides from the file and
 * refuses (422) a file where every date could be either, and the screen then asks the person to choose.
 */
type BankDateOrder = 'auto' | 'day' | 'us';

interface BankFeedImportProps {
  workspaceId: string;
  accounts: ChartAccount[];
  onImport: (transactions: Partial<Transaction>[]) => void;
  onClose: () => void;
}

const BankFeedImport: React.FC<BankFeedImportProps> = ({
  workspaceId,
  accounts,
  onImport,
  onClose
}) => {
  const words = useArea(reconcileWords);
  const language = useUIStore(state => state.language);
  const screenText = (key: string, fallback: string) => translateScreenString('banking', key, language, fallback);
  const bookCurrency = useBookCurrency();
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(onClose, true);
  const [file, setFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [isMapping, setIsMapping] = useState(false);
  const [rawTransactions, setRawTransactions] = useState<BankFeedRow[]>([]);
  const [mappedTransactions, setMappedTransactions] = useState<BankFeedRow[]>([]);
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(new Set());
  const [checkedStatement, setCheckedStatement] = useState(false);
  const [dateOrder, setDateOrder] = useState<BankDateOrder>('auto');
  // the server's answer when it could not tell day-first from month-first: shown beside the choice
  const [dayMonthProblem, setDayMonthProblem] = useState('');
  // AF-001: the statement's own bank account takes the other side of each row; it was a placeholder id
  // that is in no chart of accounts, so every imported entry pointed at an account that does not exist
  // the same open-account test as the category mapping below (CodeRabbit on #457)
  const bankAccounts = accounts.filter(a => resolveAccountRole(a) === 'cash' && !a.archived && !a.isArchived && a.isActive !== false);
  const [pickedBankAccountId, setBankAccountId] = useState<string>('');
  // a pick that is no longer an open bank account (the accounts changed while the dialog is open) falls back to the first one
  const bankAccountId = bankAccounts.some(a => a.id === pickedBankAccountId) ? pickedBankAccountId : (bankAccounts[0]?.id || '');
  const user = useAuthStore(s => s.user);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  useAuthStore(s => s.userProfile);
  const matchingThreshold = useLedgerStore(state => state.matchingThreshold);

  const onDrop = useCallback((acceptedFiles: File[]) => {
    if (acceptedFiles.length > 0) {
      setFile(acceptedFiles[0]);
      setDayMonthProblem('');
    }
  }, []);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: { 'text/csv': ['.csv'] },
    multiple: false
  });
  const dropzoneRootProps = getRootProps({
    onClick: event => {
      if ((event.target as HTMLElement).closest('[data-dropzone-ignore-click]')) {
        event.stopPropagation();
      }
    },
    onKeyDown: event => {
      if ((event.target as HTMLElement).closest('[data-dropzone-ignore-click]')) {
        event.stopPropagation();
      }
    },
  });

  const handleUpload = async () => {
    if (!file || !user) return;
    setIsUploading(true);
    setCheckedStatement(false);
    
    const formData = new FormData();
    formData.append('file', file);
    formData.append('workspaceId', workspaceId);
    formData.append('dateOrder', dateOrder);
    setDayMonthProblem('');

    try {
      const data = await runCommand<BankFeedRow[]>({ path: '/api/upload-bank-csv', method: 'POST', form: formData });
      setRawTransactions(data);
      void handleAutoMap(data);
    } catch (err) {
      // every date in the file could be read either way: nothing was imported, the person chooses and uploads again.
      // Only that refusal. Every other 422 (rows that could not be read) keeps the server's own row-by-row reasons.
      if (err instanceof ServerCommandError && err.status === 422 && refusalCodeOf(err) === 'DATE_ORDER_AMBIGUOUS') {
        setDayMonthProblem(words('bankFeedImport.everyDateFileCouldBe'));
        return;
      }
      reportError(err, OperationType.SYNC, 'bank_upload', { fileName: file.name });
    } finally {
      setIsUploading(false);
    }
  };

  const fetchFromPlaid = async () => {
    if (!user) return;
    setIsUploading(true);
    try {
      const data = await syncAllSteps(bankIds => runCommand<BankSyncAnswer>({ path: '/api/v1/plaid/sync', method: 'POST', body: { workspaceId: currentWorkspaceId, ...(bankIds ? { bankIds } : {}) } }));
      if (Array.isArray(data.needsReconnect) && data.needsReconnect.length > 0) {
        toast.warning(words('bankFeedImport.bankConnectionSNeedYou', { count: data.needsReconnect.length }));
      }
      if (Array.isArray(data.failed) && data.failed.length > 0) {
        toast.warning(words('bankFeedImport.bankConnectionSCouldNot', { count: data.failed.length }));
      }
      const busy = Array.isArray(data.busy) ? data.busy.length : 0;
      if (busy > 0) toast.info(words('bankFeedImport.bankConnectionSBeingSynced', { busy }));
      // a connection is busy and none synced: the dialog stays open to try again (CodeRabbit on #455)
      if (busy > 0 && (Number(data.synced) || 0) === 0) return;

      // AF-001: the server already stored these rows as bank lines (with the cursor, in one transaction);
      // booking them again here would make a second record of the same bank event (Codex on #439)
      // the lines actually added, not Plaid's raw rows (card holds and rows already stored are not new lines)
      const count = typeof data.storedLines === 'number' ? data.storedLines : 0;
      if (count > 0) toast.success(words('bankFeedImport.bankLineSDownloadedReview', { count }));
      else toast.info(words('bankFeedImport.bankFeedSyncedNoNew'));
      onClose();
    } catch (err) {
      reportError(err, OperationType.SYNC, 'plaid_sync');
    } finally {
      setIsUploading(false);
    }
  };

  const handleAutoMap = async (transactions: BankFeedRow[]) => {
    if (!user) return;
    setIsMapping(true);
    try {
      // Fetch automated rules for local deterministic evaluation
      const qRules = query(
        collection(db, 'autoRules'),
        // EG-9: the workspace's rules, whoever made them (the server suggests from the same rules)
        where('workspaceId', '==', workspaceId)
      );
      const rulesSnap = await getDocs(qRules);
      const activeRules = rulesSnap.docs.map(d => ({ id: d.id, ...d.data() } as AutoRule));

      // Fetch sample historical fields to train dynamic Bayesian auto-learner
      const qHistory = query(
        collection(db, 'transactions'),
        where('workspaceId', '==', workspaceId),
        where('uid', '==', user.uid),
        limit(1000)
      );
      const historySnap = await getDocs(qHistory);
      const historicalTxs = historySnap.docs.map(d => d.data() as Transaction).filter(isPostable);

      const dimensionNodes = useLedgerStore.getState().dimensionNodes;
      const localEngine = new MatchingEngine(activeRules, {}, '', Math.max(0.5, matchingThreshold - 0.03), historicalTxs, dimensionNodes, accounts);

      const resolvedBatch: BankFeedRow[] = [];
      const outstandingForAI: BankFeedRow[] = [];

      for (const t of transactions) {
        // Step A: Check if Excel/CSV row already contains a pre-labeled category! (Bypass of AI)
        if (t.category && typeof t.category === 'string' && t.category.trim().length > 0) {
          const rawCat = t.category.trim().toLowerCase();
          
          // Try to map exactly to account name or account code (skip archived/inactive)
          const matchedAcct = accounts.find(a => 
            !a.archived && !(a as ChartAccount & { isArchived?: boolean }).isArchived && a.isActive !== false && (
              a.name.toLowerCase() === rawCat || 
              a.code === rawCat ||
              a.name.toLowerCase().includes(rawCat)
            )
          );

          if (matchedAcct) {
            resolvedBatch.push({
              ...t,
              accountId: matchedAcct.id,
              category: matchedAcct.name,
              confidence: 1.0,
              matchSource: words('bankFeedImport.source.labeled')
            });
            continue;
          }
        }

        // Step A.5 (EG-9): the bank rules, the same pure function the server runs on every imported line
        const ruled = suggestFromRules(activeRules, { description: t.description, amountCents: t.amountCents, date: t.date }, { accounts, nodes: dimensionNodes });
        const ruledAcct = ruled?.accountId ? accounts.find(a => a.id === ruled.accountId) : undefined;
        if (ruled && ruledAcct) {
          resolvedBatch.push({ ...t, accountId: ruledAcct.id, category: ruledAcct.name, confidence: 1, matchSource: words('bankFeedImport.source.rule', { rule: ruled.ruleIds[0]! }), dimensions: Object.keys(ruled.dimensions).length ? ruled.dimensions : undefined });
          continue;
        }

        // Step B: Match with high-efficiency local rule engine OR dynamic Bayesian classification
        const dbg = localEngine.debugResolveCategory(t.description);
        if (dbg && dbg.accountName !== 'Manual Review') {
          const matchedAcct = accounts.find(a => a.name === dbg.accountName);
          if (matchedAcct) {
            const source = dbg.layer.includes('Rule:') ? 'Local Rule Machine' : 'Dynamic Auto-Learner';
            resolvedBatch.push({
              ...t,
              accountId: matchedAcct.id,
              category: matchedAcct.name,
              confidence: Number(dbg.confidence?.toFixed(2)) || 0.95,
              matchSource: dbg.layer || source,
              dimensions: dbg.dimensions || undefined
            });
            continue;
          }
        }

        // Step C: Otherwise, delegate to external analysis
        outstandingForAI.push(t);
      }

      // Step C: Process remaining using fast mathematical model fallback (Bypassing LLMs for speed and strict deterministic mapping)
      const aiMapped: Partial<BankFeedRow>[] = [];
      if (outstandingForAI.length > 0) {
        outstandingForAI.forEach(t => {
          const dbg = localEngine.debugResolveCategory(t.description);
          // If the fallback engine resolves exactly to "Manual Review", let it stay as Uncategorized for manual review, otherwise map it
          const matchedAcct = 
            (dbg && dbg.accountName !== 'Manual Review') 
              ? accounts.find(a => a.name === dbg.accountName) 
              : null;
          
          if (matchedAcct) {
            aiMapped.push({
              id: t.id,
              accountId: matchedAcct.id,
              category: matchedAcct.name,
              confidence: Number(dbg.confidence?.toFixed(2)) || 0.65,
              matchSource: dbg.layer || words('bankFeedImport.source.model'),
              dimensions: dbg.dimensions || undefined
            });
          } else {
            // Put it into Manual Review
            const uncatAcc = accounts.find(a => a.name === 'Uncategorized') || accounts.find(a => a.type === 'expense') || accounts[0];
            aiMapped.push({
              id: t.id,
              accountId: uncatAcc?.id || '',
              category: uncatAcc?.name || 'Uncategorized',
              confidence: 0,
              matchSource: dbg.layer || words('bankFeedImport.source.manual'),
              dimensions: dbg.dimensions || undefined
            });
          }
        });
      }

      // Combine direct matches with AI/fallback mappings
      const combined = transactions.map(t => {
        const resolvedDirect = resolvedBatch.find(m => m.id === t.id);
        if (resolvedDirect) return resolvedDirect;

        const resolvedAI = aiMapped.find(m => m.id === t.id);
        return { ...t, ...resolvedAI };
      });

      // stale-async: suggestions worked out from other books' rules and history are not offered here
      if (useAuthStore.getState().currentWorkspaceId !== workspaceId) return;
      setMappedTransactions(combined);
      setSelectedIndices(new Set(combined.keys()));
    } catch (err) {
      if (useAuthStore.getState().currentWorkspaceId !== workspaceId) return;
      reportError(err, OperationType.SYNC, 'bank_auto_map');
    } finally {
      setIsMapping(false);
    }
  };

  const handleConfirm = () => {
    if (!user || !checkedStatement) return;
    const bankAccount = bankAccounts.find(a => a.id === bankAccountId);
    if (!bankAccount) {
      toast.error(words('bankFeedImport.chooseBankAccountStatementBelongs'));
      return;
    }
    const toImport = mappedTransactions
      .filter((_, idx) => selectedIndices.has(idx))
      .map(t => {
        const fallbackAcc = accounts.find(a => a.name === 'Uncategorized') || accounts.find(a => a.type === 'expense') || accounts[0];
        const accountId = t.accountId || fallbackAcc?.id || '';
        const account = accounts.find(a => a.id === accountId);
        const importIdentity = generateImportIdentity('bank_feed', 'feed_item', {
          date: t.date,
          amountCents: t.amountCents,
          description: t.description,
        }, 0);
        
        return {
          uid: user.uid,
          workspaceId,
          date: t.date,
          description: t.description,
          amountCents: t.amountCents,
          bankAccountId: bankAccount.id,
          totalAmountCents: Math.abs(t.amountCents),
          type: 'actual' as const,
          status: 'completed' as const,
          isCleared: true,
          importIdentity,
          lines: [
            {
              accountId: accountId,
              accountName: account?.name || 'Uncategorized',
              // a statement row is signed as the bank moves (money out is negative): the category takes the
              // other side, as in the server's split (bankLineService), so a withdrawal debits the expense (CodeRabbit on #457)
              amountCents: -t.amountCents
            },
            {
              accountId: bankAccount.id,
              accountName: bankAccount.name,
              amountCents: t.amountCents
            }
          ],
          createdAt: new Date().toISOString()
        };
      });
    
    onImport(toImport);
    onClose();
  };

  return (
    <div {...overlayDialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-md p-4">
      <motion.div 
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="bg-[var(--ink)] rounded-[40px] shadow-2xl w-full max-w-4xl max-h-[90dvh] flex flex-col overflow-hidden border border-[var(--line)]"
      >
        <div className="p-4 md:p-8 border-b border-[var(--line)] flex items-center justify-between bg-[var(--ink)]/30">
          <div>
            <h2 id={overlayTitleId} className="text-xl font-black text-[var(--text)] uppercase italic tracking-tighter">{words('bankFeedImport.importBankFeed')}</h2>
            <p className="text-xs font-black text-[var(--muted)] uppercase tracking-[0.2em] mt-1 opacity-40">{words('bankFeedImport.csvImportRuleBasedCategorization')}</p>
          </div>
          <button type="button" onClick={onClose} className="dialog-close btn-quiet btn-icon" aria-label={words('bankFeedImport.close')}>
            <AlertCircle aria-hidden="true" className="rotate-45" size={20} />
          </button>
        </div>

        <div role="region" aria-label={words('bankFeedImport.importBankFeed')} tabIndex={0} className="flex-1 overflow-auto p-4 md:p-8 bg-[var(--ink)]">{/* NOSONAR: S6845 — focusable scrollable dialog body */}
          <p role="note" className="mb-4 text-sm text-[var(--text)]">
            {words('bankFeedImport.fileAnyRowWhoseDate')}
          </p>
          {rawTransactions.length > 0 && (
            <label className="mb-4 flex items-start gap-2 text-sm text-[var(--text)]">
              <input type="checkbox" checked={checkedStatement} onChange={e => setCheckedStatement(e.target.checked)} />
              {words('bankFeedImport.iComparedPreviewOriginalStatement')}
            </label>
          )}
          {!rawTransactions.length ? (
            <div 
              {...dropzoneRootProps}
              className={cn(
                "border-2 border-dashed rounded-xl p-20 flex flex-col items-center justify-center transition-all cursor-pointer group",
                isDragActive ? "border-[var(--brass)] bg-[var(--brass)]/5" : "border-[var(--line)] hover:border-[var(--brass)]/30 hover:bg-[var(--ink)]/20"
              )}
            >
              <input className="input-field" {...getInputProps()} aria-label={words('bankFeedImport.uploadBankStatement')} />
              <div className="w-24 h-24 bg-[var(--ink)] rounded-xl flex items-center justify-center mb-8 border border-[var(--line)] group-hover:scale-110 transition-transform">
                <Upload aria-hidden="true" className={cn("text-[var(--muted)] group-hover:text-[var(--brass-text)] transition-colors", isDragActive && "text-[var(--brass-text)]")} size={40} />
              </div>
              {file ? (
                <div className="text-center">
                  <p className="text-lg font-black text-[var(--text)] italic uppercase tracking-tight">{file.name}</p>
                  <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest mt-1">{words('bankFeedImport.kbFile', { size: (file.size / 1024).toFixed(1) })}</p>
                  {/* inside the drop area: a click on the choice must not open the file browser */}
                  <div role="presentation" data-dropzone-ignore-click className="mt-6 text-left">
                    <label className="block text-sm font-semibold text-[var(--text)]">
                      {words('bankFeedImport.datesFile')}
                      <select
                        value={dateOrder}
                        onChange={e => { setDateOrder(e.target.value as BankDateOrder); setDayMonthProblem(''); }}
                        disabled={isUploading}
                        aria-describedby={dayMonthProblem ? 'bank-date-order-problem' : undefined}
                        aria-invalid={dayMonthProblem ? true : undefined}
                        className="input-field mt-1 block w-full min-h-11 px-3 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-sm text-[var(--text)]"
                      >
                        <option value="auto">{words('bankFeedImport.workOutFromFile')}</option>
                        <option value="day">{words('bankFeedImport.dayFirst31122026')}</option>
                        <option value="us">{words('bankFeedImport.monthFirst12312026')}</option>
                      </select>
                    </label>
                    {dayMonthProblem && <p id="bank-date-order-problem" role="alert" className="mt-2 text-sm text-[var(--warn)] dark:text-[var(--warn)]">{dayMonthProblem}</p>}
                  </div>
                  <button 
                    type="button"
                    onClick={(e) => { e.stopPropagation(); void handleUpload(); }}
                    disabled={isUploading}
                    aria-busy={isUploading}
                    className="btn-primary mt-10 px-10 py-3 font-black uppercase tracking-[0.2em] text-xs shadow-xl shadow-ledger-accent/20"
                  >
                    {isUploading ? <Loader2 aria-hidden="true" className="animate-spin" size={18} /> : <ArrowRight aria-hidden="true" size={18} />}
                    {isUploading ? screenText('deposit.saving', 'Saving…') : words('bankFeedImport.uploadFile')}
                  </button>
                </div>
              ) : (
                <div className="text-center flex flex-col items-center">
                  <p className="text-lg font-black text-[var(--text)] uppercase italic tracking-tighter">{words('bankFeedImport.uploadBankStatement')}</p>
                  <p className="text-xs font-black text-[var(--muted)] uppercase tracking-[0.3em] mt-2 opacity-40 mb-8">{words('bankFeedImport.dropCsvFileHereClick')}</p>
                  
                  <div role="presentation" data-dropzone-ignore-click className="flex gap-4 items-center mt-4">
                    <PlaidConnectButton />
                    <button 
                      type="button"
                      onClick={(e) => { e.stopPropagation(); void fetchFromPlaid(); }}
                      disabled={isUploading}
                      aria-busy={isUploading}
                      className="btn-tonal h-12 px-6 font-black text-xs uppercase tracking-widest shadow-sm"
                    >
                      {isUploading ? <Loader2 aria-hidden="true" size={14} className="animate-spin" /> : <ArrowRight aria-hidden="true" size={14} />}
                      {isUploading ? screenText('status.syncing', 'Syncing...') : words('bankFeedImport.syncFromPlaid')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-6">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-3">
                   <div className="w-2 h-2 rounded-full bg-[var(--brass)] animate-pulse" />
                   <p className="text-xs font-black text-[var(--muted)] uppercase tracking-[0.2em]">
                    {isMapping ? words('bankFeedImport.categorizingRules') : words('bankFeedImport.rowsReady', { count: mappedTransactions.length })}
                  </p>
                </div>
                {!isMapping && (
                  <button 
                    type="button"
                    onClick={() => setSelectedIndices(new Set(mappedTransactions.keys()))}
                    className="btn-quiet min-h-0 px-1 py-0 text-xs font-black uppercase tracking-[0.2em] text-[var(--brass-text)] hover:text-[var(--brass-text)] link-affordance"
                  >
                    {words('bankFeedImport.selectAll')}
                  </button>
                )}
              </div>

              <div className="border border-[var(--line)] rounded-xl overflow-hidden bg-[var(--surface)]/50">
                <RowTable
caption={words('bankFeedImport.importedBankLines')}
captionClassName={"sr-only"}
tableClassName={"w-full text-left text-sm border-collapse"}
headRowClassName={''}
headerRowClassName={"bg-[var(--ink)]/50 border-b border-[var(--line)]"}
bodyClassName={"divide-y divide-ledger-line/50"}
rows={mappedTransactions.map((tx, idx) => ({ tx, idx }))}
rowKey={({ tx }) => tx.id}
rowHeaderClassName={'font-normal text-start'}
rowClassName={({ idx }) => cn("hover:bg-[var(--ink)]/30 transition-all group", !selectedIndices.has(idx) && "opacity-30")}
columns={[
{ header: <span className="sr-only">{words('bankFeedImport.actions')}</span>, headClassName: "px-6 py-4 w-12", className: "px-6 py-4", cell: ({ idx }) => (<button aria-pressed={selectedIndices.has(idx)} aria-label={selectedIndices.has(idx) ? words('bankFeedImport.deselectBankStatementRow', { idx: idx + 1 }) : words('bankFeedImport.selectBankStatementRow', { idx: idx + 1 })}
                            onClick={() => {
                              const next = new Set(selectedIndices);
                              if (next.has(idx)) next.delete(idx);
                              else next.add(idx);
                              setSelectedIndices(next);
                            }}
                            className={cn(
                              "btn-quiet btn-icon option-state min-h-0 min-w-0 w-6 h-6 rounded-lg border p-0",
                              selectedIndices.has(idx) ? "" : "border-[var(--line)] bg-[var(--ink)] text-[var(--muted)]"
                            )}
                          >
                            {selectedIndices.has(idx) && <Check aria-hidden="true" size={14} />}
                          </button>) },
{ header: words('bankFeedImport.date'), headClassName: "px-4 py-4 font-black text-[var(--muted)] uppercase tracking-widest text-xs", className: "px-4 py-4 text-xs font-mono font-bold text-[var(--muted)]", cell: ({ tx }) => formatDate(tx.date) },
{ header: words('bankFeedImport.description'), rowHeader: true, headClassName: "px-4 py-4 font-black text-[var(--muted)] uppercase tracking-widest text-xs", className: "px-4 py-4 font-black text-[var(--text)] italic uppercase tracking-tight text-xs", cell: ({ tx }) => (tx.description) },
{ header: words('bankFeedImport.amount'), headClassName: "px-4 py-4 font-black text-[var(--muted)] uppercase tracking-widest text-xs", className: "px-4 py-4 font-mono font-black text-[var(--text)] text-sm tabular-nums", cell: ({ tx }) => (formatCurrency(tx.amountCents, bookCurrency)) },
{ header: words('bankFeedImport.suggestedCategory'), headClassName: "px-4 py-4 font-black text-[var(--muted)] uppercase tracking-widest text-xs", className: "px-4 py-4", cell: ({ tx }) => (isMapping ? (
                            <div className="h-2 w-24 bg-[var(--ink)] animate-pulse rounded-full" />
                          ) : (
                            <div className="flex flex-col gap-0.5">
                              <div className="flex items-center gap-2">
                                <span className="px-3 py-1 bg-[var(--brass)]/10 text-[var(--brass-text)] border border-[var(--brass)]/20 rounded-lg text-xs font-medium uppercase tracking-wider">
                                  {tx.category || words('bankFeedImport.pending')}
                                </span>
                                <CategoryWhyPopover 
                                  description={tx.description}
                                  accountName={tx.category}
                                />
                                <span className="text-xs font-mono text-[var(--muted)]/40 font-bold uppercase tracking-tighter">
                                  {words('bankFeedImport.match', { value: Math.round((tx.confidence || 0) * 100) })}
                                </span>
                              </div>
                              {tx.matchSource && (
                                <span className="text-xs text-[var(--pos)] uppercase tracking-widest font-black italic mt-0.5">
                                  {tx.matchSource}
                                </span>
                              )}
                            </div>
                          )) }
]}
/>
              </div>
            </div>
          )}
        </div>

        <div className="p-4 md:p-8 border-t border-[var(--line)] flex items-center justify-end gap-5 bg-[var(--ink)]/20">
          {rawTransactions.length > 0 && (
            <label className="mr-auto flex items-center gap-2 text-xs font-black text-[var(--muted)] uppercase tracking-[0.2em]">
              {words('bankFeedImport.bankAccount')}
              <select
                value={bankAccountId}
                onChange={e => setBankAccountId(e.target.value)}
                className="input-field min-h-11 normal-case tracking-normal text-xs font-semibold text-[var(--text)] bg-[var(--ink)] border border-[var(--line)] rounded-xl px-3 py-2"
              >
                {bankAccounts.length === 0 && <option value="">{words('bankFeedImport.noBankAccountChartAccounts')}</option>}
                {bankAccounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
          )}
          <button type="button" onClick={onClose} className="btn-quiet px-8 py-3 text-xs font-black uppercase tracking-[0.2em]" aria-label={words('bankFeedImport.cancel')}>
            {words('bankFeedImport.cancel')}
          </button>
          <button 
            type="button"
            onClick={handleConfirm}
            disabled={!selectedIndices.size || isMapping || !bankAccountId || !checkedStatement}
            className="btn-tonal px-10 py-3 font-black uppercase tracking-[0.2em] text-xs shadow-xl shadow-ledger-accent/20"
           aria-label={words('bankFeedImport.importSelectedRows')}>
            {words('bankFeedImport.importRows', { count: selectedIndices.size })}
          </button>
        </div>
      </motion.div>
    </div>
  );
};

export default BankFeedImport;

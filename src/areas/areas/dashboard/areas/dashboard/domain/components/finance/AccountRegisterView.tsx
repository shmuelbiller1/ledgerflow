import { RowTable } from '../ui/RowTable';
import React, { useState, useMemo } from 'react';
import { usePagedRows } from '../../hooks/usePagedRows';
import { ShowMoreRows } from '../common/ShowMoreRows';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { Transaction } from '../../types';
import { isExpenseAccount, isPostable, lineAmount, transactionDate } from '../../lib/txFilters';
import { formatDate, formatDecimal, formatCurrency, cn, getLocalDateISO } from '../../lib/utils';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { setCleared } from '../../areas/banking/ui/clearanceActions';
import { toast } from 'sonner';
import { calculateAccountRegisterBalances, visibleAccountRegisterEntries } from '../../lib/accountRegister';
import { useServerOpening } from '../../hooks/useServerOpening';
import { BookOpen, Search, CheckCircle2, Circle, Filter, Building2 } from 'lucide-react';
import { useReportText } from '../reporting/useReportText';
import { financeWords } from '../../locales/areas/finance';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useEntryParties } from '../../areas/reports/ui/useEntryParties';
import { normalizeSearchText } from '../../lib/textNormalization';
import { stateWord } from '../../lib/stateWord';

export const AccountRegisterView: React.FC = () => {
  const words = useArea(financeWords);
  const reportText = useReportText();
  const accounts = useLedgerStore(s => s.accounts);
  const transactions = useLedgerStore(s => s.transactions);
  const updateTransaction = useLedgerStore(s => s.updateTransaction);
  // L-123 step 3: the header balance = the server's sum through the oldest loaded day + the loaded entries after it
  const serverOpening = useServerOpening(transactions);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const homeCurrency = useBookCurrency();
  const role = useCurrentRole();
  const canClear = role === 'owner' || role === 'accountant' || role === 'bookkeeper';
  // the entry being marked cleared, and the day the bank cleared it (CA-04)
  const [clearing, setClearing] = useState<string | null>(null);
  const [clearOn, setClearOn] = useState('');

  // Default to first cash or asset account
  const defaultAccount = useMemo(() => {
    return accounts.find(a => a.type === 'asset') || accounts[0] || null;
  }, [accounts]);

  const [selectedAccountId, setSelectedAccountId] = useState<string>(() => defaultAccount?.id || '');
  const [unclearedOnly, setUnclearedOnly] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const parties = useEntryParties(transactions, Boolean(searchQuery.trim()));

  const selectedAccount = useMemo(() => {
    return accounts.find(a => a.id === selectedAccountId) || defaultAccount;
  }, [accounts, selectedAccountId, defaultAccount]);

  // Extract all lines for this account across postable transactions, sorted newest first
  const { entries, registerCalculation } = useMemo(() => {
    if (!selectedAccount) {
      return { entries: [], registerCalculation: { endingBalanceMinor: 0, runningNewestFirst: [] } };
    }

    // debit-nature: assets and every kind of expense (expense, cost_of_goods, cogs: isExpenseAccount)
    const isDebitNature = selectedAccount.type === 'asset' || isExpenseAccount(selectedAccount);
    const openingBalance = selectedAccount.openingBalanceCents || 0;

    const rawEntries: Array<{
      id: string;
      txId: string;
      date: string;
      reference?: string;
      payee?: string;
      description: string;
      accountId: string;
      deltaMinor: number;
      debitMinor: number;
      creditMinor: number;
      isCleared: boolean;
      clearanceDate: string;
      originalTx: Transaction;
    }> = [];

    let totalActivityMinor = 0;
    // with the server's answer, the entries it summed (dated up to its day) count through it, not one by one
    const serverCents = serverOpening ? (serverOpening.accounts[selectedAccount.id] || 0) : 0;
    if (serverOpening) totalActivityMinor += isDebitNature ? serverCents : -serverCents;

    // Filter postable transactions
    const postableTxs = transactions.filter(isPostable);

    // Collect all lines for this account
    postableTxs.forEach(tx => {
      tx.lines?.forEach((line, lineIdx) => {
        if (line.accountId === selectedAccount.id) {
          const amt = lineAmount(line, tx, homeCurrency);
          // For debit-nature accounts: positive amount is debit (+), negative is credit (-)
          // The delta to the balance:
          const delta = isDebitNature ? amt : -amt;
          if (!serverOpening || transactionDate(tx) > serverOpening.asOf) totalActivityMinor += delta;

          rawEntries.push({
            id: `${tx.id}-${lineIdx}`,
            txId: tx.id,
            date: tx.date,
            reference: (tx as typeof tx & { reference?: string; checkNumber?: string; entity?: string; isReconciled?: boolean }).reference || (tx as typeof tx & { reference?: string; checkNumber?: string; entity?: string; isReconciled?: boolean }).checkNumber || '',
            payee: (tx as typeof tx & { reference?: string; checkNumber?: string; entity?: string; isReconciled?: boolean }).payee || (tx as typeof tx & { reference?: string; checkNumber?: string; entity?: string; isReconciled?: boolean }).entity || '',
            description: line.description || tx.description || words('accountRegisterView.transaction'),
            accountId: line.accountId,
            deltaMinor: delta,
            debitMinor: amt > 0 ? amt : 0,
            creditMinor: amt < 0 ? Math.abs(amt) : 0,
            // cleared by reconciliation (isCleared) or marked here; it used to read only isReconciled, so
            // entries cleared by reconciliation showed as not cleared
            isCleared: tx.isCleared === true || (line as typeof line & { isCleared?: boolean }).isCleared === true || (tx as typeof tx & { reference?: string; checkNumber?: string; entity?: string; isReconciled?: boolean }).isReconciled === true,
            clearanceDate: tx.clearanceDate || (typeof tx.clearedAt === 'string' ? tx.clearedAt.slice(0, 10) : ''),
            originalTx: tx
          });
        }
      });
    });

    // Sort newest first
    rawEntries.sort((a, b) => {
      const cmp = b.date.localeCompare(a.date);
      if (cmp !== 0) return cmp;
      return b.txId.localeCompare(a.txId);
    });

    // Guard integer values for calculation
    const safeStart = Number.isSafeInteger(openingBalance) ? openingBalance : 0;
    const safeActivity = Number.isSafeInteger(totalActivityMinor) ? totalActivityMinor : 0;
    const newestAmounts = rawEntries.map(e => Number.isSafeInteger(e.deltaMinor) ? e.deltaMinor : 0);

    const calc = calculateAccountRegisterBalances(safeStart, safeActivity, newestAmounts);

    return {
      entries: rawEntries,
      registerCalculation: calc
    };
  }, [selectedAccount, transactions, serverOpening, homeCurrency, words]);

  // Filter entries based on search and uncleared filter
  const displayedEntries = useMemo(() => {
    let list = entries.map((entry, idx) => ({
      ...entry,
      runningBalanceMinor: registerCalculation.runningNewestFirst[idx] ?? 0
    }));

    if (unclearedOnly) {
      list = visibleAccountRegisterEntries(list, true);
    }

    if (searchQuery.trim()) {
      const q = normalizeSearchText(searchQuery).trim();
      // found by who the entry is with today too, and then shown by that name
      list = list.filter(e => [e.description, e.reference, e.payee, parties?.customer(e.originalTx), parties?.vendor(e.originalTx)].some(text => normalizeSearchText(text).includes(q)))
        .map(e => ({ ...e, payee: parties?.customer(e.originalTx) || parties?.vendor(e.originalTx) || e.payee }));
    }

    return list;
  }, [entries, registerCalculation, unclearedOnly, searchQuery, parties]);
  // #642: a busy account draws its first page of lines at once (printing draws them all)
  const paged = usePagedRows(displayedEntries, `${selectedAccount?.id || ''}|${unclearedOnly}|${searchQuery}`);

  // Cleared / not cleared is saved through the server (CA-04); it used to change only this screen
  // and was gone after a reload. Marking cleared asks for the day the bank cleared it.
  const handleToggleCleared = async (txId: string, currentCleared: boolean) => {
    const tx = transactions.find(t => t.id === txId);
    if (!tx || !canClear) return;
    if (!currentCleared) {
      const today = getLocalDateISO();
      setClearOn(String(tx.date || '').slice(0, 10) > today ? String(tx.date).slice(0, 10) : today);
      setClearing(txId);
      return;
    }
    try {
      await setCleared(workspaceId, [txId], { cleared: false });
      updateTransaction(txId, { isCleared: false, isReconciled: false, clearanceDate: undefined, clearedAt: undefined } as Partial<Transaction>);
      toast.success(words('accountRegisterView.markedAsNotCleared'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const confirmCleared = async (txId: string) => {
    try {
      await setCleared(workspaceId, [txId], { cleared: true, clearanceDate: clearOn });
      updateTransaction(txId, { isCleared: true, clearanceDate: clearOn } as Partial<Transaction>);
      setClearing(null);
      toast.success(words('accountRegisterView.cleared', { clearOn: formatDate(clearOn) }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div id="account-register-view" className="flex flex-col h-full bg-[var(--surface)] text-[var(--text)] overflow-hidden">
      {/* Header */}
      <div className="p-4 border-b border-[var(--border)] flex flex-col md:flex-row md:items-center justify-between gap-4 shrink-0 bg-[var(--surface-sunken)]">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-[var(--accent)]/10 text-[var(--accent)] rounded-lg">
            <BookOpen aria-hidden="true" className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight">{words('accountRegisterView.accountRegister')}</h1>
            <p className="text-xs text-[var(--text-muted)]">{words('accountRegisterView.checkbookStyleRunningLedgerTransactional')}</p>
          </div>
        </div>

        {/* Account Selector & Filters */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex min-w-0 max-w-full items-center gap-2">
            <Building2 aria-hidden="true" className="w-4 h-4 shrink-0 text-[var(--text-muted)]" />
            <select aria-label={words('accountRegisterView.registerAccount')}
              id="select-register-account"
              value={selectedAccount?.id || ''}
              onChange={e => setSelectedAccountId(e.target.value)}
              className="input-field min-w-0 bg-[var(--surface)] border border-[var(--border)] rounded-md px-3 py-1.5 text-sm font-medium focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
            >
              {accounts.map(acc => (
                <option key={acc.id} value={acc.id}>
                  {acc.code ? `${acc.code} — ` : ''}{acc.name} ({stateWord(acc.type)})
                </option>
              ))}
            </select>
          </div>

          <button
            id="btn-register-uncleared-toggle"
            aria-pressed={unclearedOnly}
            onClick={() => setUnclearedOnly(prev => !prev)}
            className="option-state btn-quiet text-xs font-semibold"
          >
            <Filter aria-hidden="true" className="w-3.5 h-3.5" />
            <span>{unclearedOnly ? words('accountRegisterView.unclearedOnly') : words('accountRegisterView.allEntries')}</span>
          </button>
        </div>
      </div>

      {/* L-123: the balances are totals of every entry, the rows are the loaded entries */}
      <p className="px-4 pt-3 text-xs text-[var(--text-muted)]" data-testid="register-balances-source">
        {serverOpening ? words('accountRegisterView.balancesIncludeEveryEntryThrough', { asOf: formatDate(serverOpening.asOf) }) : words('accountRegisterView.balancesRowsLoadedEntries')}
      </p>
      {/* Metric Cards Banner */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-4 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="bg-[var(--surface-sunken)] p-3 rounded-lg border border-[var(--border)]">
          <span className="text-xs text-[var(--text-muted)] font-medium">{words('accountRegisterView.openingBalance')}</span>
          <p className="text-base font-semibold mt-0.5 tabular-nums">
            {formatCurrency(selectedAccount?.openingBalanceCents || 0, homeCurrency)}
          </p>
        </div>
        <div className="bg-[var(--surface-sunken)] p-3 rounded-lg border border-[var(--border)]">
          <span className="text-xs text-[var(--text-muted)] font-medium">{words('accountRegisterView.periodActivity')}</span>
          <p className={cn(
            "text-base font-semibold mt-0.5",
            (registerCalculation.endingBalanceMinor - (selectedAccount?.openingBalanceCents || 0)) >= 0 ? "text-[var(--pos)]" : "text-[var(--neg)]"
          )}>
            {formatCurrency(registerCalculation.endingBalanceMinor - (selectedAccount?.openingBalanceCents || 0), homeCurrency)}
          </p>
        </div>
        <div className="bg-[var(--surface-sunken)] p-3 rounded-lg border border-[var(--border)]">
          <span className="text-xs text-[var(--text-muted)] font-medium">{words('accountRegisterView.currentRegisterBalance')}</span>
          <p className="text-base font-bold text-[var(--accent)] mt-0.5 tabular-nums">
            {formatCurrency(registerCalculation.endingBalanceMinor, homeCurrency)}
          </p>
        </div>
        <div className="bg-[var(--surface-sunken)] p-3 rounded-lg border border-[var(--border)]">
          <span className="text-xs text-[var(--text-muted)] font-medium">{words('accountRegisterView.totalRegisteredRows')}</span>
          <p className="text-base font-semibold mt-0.5">
            {words('accountRegisterView.rows', { count: displayedEntries.length })}
          </p>
        </div>
      </div>

      {/* Search Input */}
      <div className="px-4 py-2 border-b border-[var(--border)] flex items-center gap-2 bg-[var(--surface-sunken)]">
        <Search aria-hidden="true" className="w-4 h-4 text-[var(--text-muted)]" />
        <input aria-label={words('accountRegisterView.filterRegisterPayeeReferenceDescription')}
          id="input-register-search"
          type="text"
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
          placeholder={words('accountRegisterView.filterRegisterPayeeReferenceDescription2')}
          className="input-field bg-transparent border-none text-sm w-full focus:outline-none placeholder:text-[var(--text-muted)]"
        />
      </div>

      {/* Checkbook Register Table */}
      <div className="flex-1 overflow-auto custom-scrollbar">
        <RowTable
          windowed /* D-61: long list, drawn near the screen only */
caption={words('accountRegisterView.accountRegister')}
captionClassName={"sr-only"}
tableClassName={"w-full text-left border-collapse text-xs sm:text-sm"}
headRowClassName={"sticky top-0 bg-[var(--surface-sunken)] border-b border-[var(--border)] text-[var(--text-muted)] uppercase tracking-wider font-semibold text-xs z-10"}
bodyClassName={"divide-y divide-[var(--border)]"}
rows={paged.visible}
rowKey={entry => entry.id}
rowHeaderClassName={'font-normal text-start'}
rowClassName={entry => cn(
                    "hover:bg-[var(--surface-sunken)]/60 transition-colors",
                    entry.isCleared && "bg-[var(--pos)]/[0.02]"
                  )}
emptyRow={<tr>
                <td colSpan={8} className="py-12 text-center text-[var(--text-muted)]">
                  {words('accountRegisterView.noRegisterEntriesFoundAccount')}
                </td>
              </tr>}
renderDetail={entry => (clearing === entry.txId && (<div className="flex flex-wrap items-center gap-2 text-xs">
                        <label className="flex items-center gap-1.5">{words('accountRegisterView.clearedBank')}
                          <input type="date" value={clearOn} min={String(entry.date).slice(0, 10)} onChange={e => setClearOn(e.target.value)}
                            className="input-field px-2 py-1 border border-[var(--border)] rounded bg-[var(--surface)]" />
                        </label>
                        <button type="button" disabled={!clearOn || clearOn < String(entry.date).slice(0, 10)} onClick={() => void confirmCleared(entry.txId)}
                          className="btn-primary">{words('accountRegisterView.markCleared')}</button>
                        <button type="button" onClick={() => setClearing(null)} className="btn-quiet">{words('accountRegisterView.cancel')}</button>
                      </div>))}
columns={[
{ header: reportText('r.col-clr', 'Clr'), headClassName: "py-2.5 px-3 w-10 text-center", className: "py-2.5 px-3 text-center", cell: entry => (<button aria-label={entry.isCleared ? words('accountRegisterView.markTransactionAsUncleared') : words('accountRegisterView.markTransactionAsCleared')}
                      onClick={() => void handleToggleCleared(entry.txId, entry.isCleared)}
                      disabled={!canClear}
                      title={entry.isCleared ? (entry.clearanceDate ? canClear ? words('accountRegisterView.clearedClickUnmark', { clearanceDate: formatDate(entry.clearanceDate) }) : words('accountRegisterView.cleared2', { clearanceDate: formatDate(entry.clearanceDate) }) : canClear ? words('accountRegisterView.clearedClickUnmark2') : words('accountRegisterView.cleared3')) : canClear ? words('accountRegisterView.notClearedClickMarkCleared') : words('accountRegisterView.notCleared')}
                      className="btn-quiet btn-icon text-[var(--text-muted)] hover:text-[var(--pos)]"
                    >
                      {entry.isCleared ? (
                        <CheckCircle2 aria-hidden="true" className="w-4 h-4 text-[var(--pos)]" />
                      ) : (
                        <Circle aria-hidden="true" className="w-4 h-4 opacity-40 hover:opacity-100" />
                      )}
                    </button>) },
{ header: reportText('r.rov.col.date', 'Date'), headClassName: "py-2.5 px-3 w-28", className: "py-2.5 px-3 font-mono text-xs", cell: entry => (<>{formatDate(entry.date)}
                    {entry.isCleared && entry.clearanceDate && <div className="text-xs text-[var(--pos)]">{words('accountRegisterView.cleared4', { clearanceDate: formatDate(entry.clearanceDate) })}</div>}</>) },
{ header: reportText('r.col-ref-chk', 'Ref / Chk'), headClassName: "py-2.5 px-3 w-24", className: "py-2.5 px-3 font-mono text-xs text-[var(--text-muted)] truncate max-w-[96px]", cell: entry => (entry.reference || '—') },
{ header: reportText('r.col-payee', 'Payee'), headClassName: "py-2.5 px-3 w-40", className: "py-2.5 px-3 truncate max-w-[160px] font-medium", cell: entry => (entry.payee || '—') },
{ header: reportText('r.col-description-memo', 'Description / Memo'), rowHeader: true, headClassName: "py-2.5 px-3", className: "py-2.5 px-3 truncate max-w-[280px] text-[var(--text-muted)]", cell: entry => (entry.description) },
{ header: reportText('r.col-increase-dr', 'Increase (Dr)'), headClassName: "py-2.5 px-3 text-right w-28", className: "py-2.5 px-3 text-right font-mono text-[var(--pos)] font-medium tabular-nums", cell: entry => (entry.debitMinor > 0 ? formatDecimal(entry.debitMinor) : '') },
{ header: reportText('r.col-decrease-cr', 'Decrease (Cr)'), headClassName: "py-2.5 px-3 text-right w-28", className: "py-2.5 px-3 text-right font-mono text-[var(--neg)] font-medium tabular-nums", cell: entry => (entry.creditMinor > 0 ? formatDecimal(entry.creditMinor) : '') },
{ header: reportText('r.col-running-balance', 'Running Balance'), headClassName: "py-2.5 px-3 text-right w-32", className: "py-2.5 px-3 text-right font-mono font-semibold tabular-nums", cell: entry => (formatDecimal(entry.runningBalanceMinor)) }
]}
/>
        <ShowMoreRows shown={paged.visible.length} total={paged.total} noun={words('accountRegisterView.lines')} onMore={paged.more} onAll={paged.all} />
      </div>
    </div>
  );
};

export default AccountRegisterView;

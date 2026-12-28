import { formatDate } from '../../lib/utils';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import React, { useEffect, useMemo, useState } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useFinancialReporting, type ServerTrialBalanceData } from '../../hooks/useFinancialReporting';
import { computeTrialBalance } from '../../server/reports/computeReports';
import { collection, query, where, getDocs } from '../../lib/db/firestore';
import { db } from '../../firebase';
import type { ChartAccount, Transaction } from '../../types';
import AccountIcicle from './AccountIcicle';
import { chartsWords } from '../../locales/areas/charts';
import { useArea } from '../../locales/useArea';

export default function AccountBalanceChart({ endDate, currency }: { endDate: string; currency?: string }) {
  const uid = useAuthStore(state => state.user?.uid), workspace = useAuthStore(state => state.currentWorkspaceId);
  return <ScopedBalanceChart key={JSON.stringify([uid, workspace])} endDate={endDate} currency={currency} />;
}
function ScopedBalanceChart({ endDate, currency }: { endDate: string; currency?: string }) {
  const t = useArea(chartsWords);
  const workspace = useAuthStore(state => state.currentWorkspaceId);
  const bookCurrency = useBookCurrency();
  const guest = useAuthStore(state => state.isGuest && !state.user);
  const accounts = useLedgerStore(state => state.accounts), transactions = useLedgerStore(state => state.transactions);
  const { fetchTrialBalance } = useFinancialReporting();
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ date: string; sourceAccounts: ChartAccount[]; sourceTransactions: Transaction[]; report?: ServerTrialBalanceData; accounts?: ChartAccount[]; error?: string }>();
  const cached = useMemo(() => {
    const cacheWorkspace = guest ? 'guest' : workspace || undefined;
    const scoped = accounts.filter(account => !!cacheWorkspace && account.workspaceId === cacheWorkspace);
    return { accounts: scoped, report: computeTrialBalance(scoped, transactions.filter(tx => !!cacheWorkspace && tx.workspaceId === cacheWorkspace), endDate, undefined, bookCurrency) };
  }, [accounts, transactions, workspace, guest, endDate, bookCurrency]);
  useEffect(() => {
    if (guest || !workspace || !endDate) return;
    let active = true;
    Promise.all([fetchTrialBalance(endDate), getDocs(query(collection(db, 'chartAccounts'), where('workspaceId', '==', workspace)))]).then(([report, snapshot]) => {
      if (!report || !Array.isArray(report.accounts)) throw new Error(chartsWords.t('accountBalanceChart.accountBalanceReportCouldNot'));
      if (active) setResult({ date: endDate, sourceAccounts: accounts, sourceTransactions: transactions, report, accounts: snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id } as ChartAccount)) });
    }).catch(error => { if (active) setResult({ date: endDate, sourceAccounts: accounts, sourceTransactions: transactions, error: error instanceof Error ? error.message : chartsWords.t('accountBalanceChart.accountBalanceReportCouldNot') }); });
    return () => { active = false; };
  }, [guest, workspace, endDate, accounts, transactions, fetchTrialBalance, refresh]);
  const current = result?.date === endDate && result.sourceAccounts === accounts && result.sourceTransactions === transactions ? result : undefined;
  const records = current?.accounts || (guest ? cached.accounts : []);
  const report = current?.report || (guest ? cached.report : { accounts: [] });
  const byId = new Map(records.map(account => [account.id, account]));
  const members = report.accounts.map(row => ({ ...row, parentId: byId.get(row.id)?.parentId }));
  return <div className="space-y-2 min-w-0"><p>{t('accountBalanceChart.accountClosingBalancesAsIncluding', { endDate: formatDate(endDate) })}</p>
    {!current?.report && <p role="status">{!workspace && !guest ? t('accountBalanceChart.chooseWorkspaceReadAccountBalances') : guest ? t('accountBalanceChart.guestDemonstrationUsingLoadedHistory') : current?.error ? t('accountBalanceChart.accountBalancesUnavailable', { error: current.error }) : t('accountBalanceChart.loadingFullAccountBalances')}</p>}
    {!guest && workspace && <button type="button" disabled={!current} aria-busy={!current} className="min-h-11 px-3 border rounded disabled:opacity-50" onClick={() => { setResult(undefined); setRefresh(value => value + 1); }}>{!current ? t('accountBalanceChart.loadingFullAccountBalances') : t('accountBalanceChart.refreshAccountBalances')}</button>}
    {(guest || current?.report) && <AccountIcicle key={endDate} members={members} currency={currency} />}
  </div>;
}

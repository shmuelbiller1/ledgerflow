import React, { useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle } from 'lucide-react';
import { formatCurrency, formatDate } from '../../lib/utils';
import type { SnapshotChange } from '../../lib/closingSnapshot';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { EmptyState } from '../ui/EmptyState';
import { csvMoneyIn } from '../../lib/csvExport';
import type { ColumnDef } from '@tanstack/react-table';
import { runCommand } from '../../lib/runCommand';
import { closeWords } from '../../locales/areas/close';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';
import { monthTitle } from '../../lib/monthTitle';

/**
 * Closing balance check (CA-06): a closed month's balances on its last day, worked out again by
 * the server from the whole ledger and compared with the snapshot taken when it was closed. "Still
 * as closed" or the accounts that moved since, with the balance then and now. Read only.
 */
interface CheckResult {
  snapshot: { asOfDate: string; takenAt: string; entries: number; accounts: number } | null;
  entriesNow?: number;
  changes: SnapshotChange[];
}

export default function ClosingBalanceCheck({ workspaceId, month, currency }: { workspaceId: string; month: string; currency?: string }) {
  const t = useArea(closeWords);
  const [result, setResult] = useState<CheckResult | null>(null);
  const [error, setError] = useState('');
  const money = (cents: number) => formatCurrency(cents, currency || openBooksCurrency());

  useEffect(() => {
    if (!workspaceId) return;
    let live = true;
    void (async () => {
      try {
        const data = await runCommand<Omit<CheckResult, 'snapshot'> & { snapshot?: CheckResult['snapshot'] }>({
          path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/periods/${month}/balance-check`,
        }) ?? { changes: [] };
        if (!live) return;
        setResult({ snapshot: data.snapshot ?? null, entriesNow: data.entriesNow, changes: Array.isArray(data.changes) ? data.changes : [] });
        setError('');
      } catch (err) {
        if (live) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => { live = false; };
  }, [workspaceId, month]);

  if (error) return <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>;
  if (!result?.snapshot) return null;
  const { snapshot, changes } = result;

  /**
   * The accounts that moved since the month was closed: what the balance was then, what it is now,
   * and the difference. The account names the row, so it is a row header.
   */
  const columns: ColumnDef<SnapshotChange, unknown>[] = [
    { id: 'account', accessorFn: row => `${row.code ? `${row.code} · ` : ''}${row.name}`, header: t('closeComparisonPanel.account'), cell: info => <bdi>{String(info.getValue())}</bdi> },
    { id: 'atClose', accessorFn: row => row.atCloseCents, header: t('closingBalanceCheck.close'), cell: info => <span className="tabular-nums">{money(Number(info.getValue()))}</span> },
    { id: 'now', accessorFn: row => row.nowCents, header: t('closingBalanceCheck.now'), cell: info => <span className="tabular-nums">{money(Number(info.getValue()))}</span> },
    { id: 'difference', accessorFn: row => row.differenceCents, header: t('closingBalanceCheck.difference'), cell: info => <span className="tabular-nums font-semibold">{money(Number(info.getValue()))}</span> },
  ];
  const closedOn = formatDate(snapshot.takenAt.slice(0, 10));

  return (
    <section aria-labelledby="closing-balance-check" className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-3">
      <h2 id="closing-balance-check" className="text-sm font-semibold text-[var(--text)]">{t('closingBalanceCheck.balancesSinceClose')}</h2>
      {changes.length === 0 ? (
        <p className="text-sm text-[var(--pos)] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
          {t('closingBalanceCheck.everyBalanceStillWhatWas', { asOfDate: formatDate(snapshot.asOfDate), month: monthTitle(month), closedOn, accounts: snapshot.accounts, entries: snapshot.entries })}
        </p>
      ) : (
        <>
          <p className="text-sm text-[var(--warn)] dark:text-[var(--warn)] flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
            <span>
              {changes.length === 1 ? typeof result.entriesNow === 'number' && result.entriesNow !== snapshot.entries ? `${t('closingBalanceCheck.1AccountHasDifferentBalance', { asOfDate: formatDate(snapshot.asOfDate), month: monthTitle(month), closedOn, entries: snapshot.entries, entriesNow: result.entriesNow })} ` : `${t('closingBalanceCheck.1AccountHasDifferentBalance2', { asOfDate: formatDate(snapshot.asOfDate), month: monthTitle(month), closedOn })} ` : typeof result.entriesNow === 'number' && result.entriesNow !== snapshot.entries ? `${t('closingBalanceCheck.accountsHaveDifferentBalanceThan', { count: changes.length, asOfDate: formatDate(snapshot.asOfDate), month: monthTitle(month), closedOn, entries: snapshot.entries, entriesNow: result.entriesNow })} ` : `${t('closingBalanceCheck.accountsHaveDifferentBalanceThan2', { count: changes.length, asOfDate: formatDate(snapshot.asOfDate), month: monthTitle(month), closedOn })} `}{t('closingBalanceCheck.auditTrailShowsWhatWas')}
            </span>
          </p>
          <TanStackDataGrid
            caption={t('closingBalanceCheck.balancesCloseNow', { asOfDate: formatDate(snapshot.asOfDate) })}
            data={changes}
            columns={columns}
            rowHeaderColumn="account"
            pageSize={25}
            searchPlaceholder={t('closingBalanceCheck.searchAccounts')}
            searchLabel={t('closingBalanceCheck.searchAccountsDifferentBalance')}
            columnScope="closing-balance-check"
            columnLabel={t('closingBalanceCheck.balancesSinceCloseColumns')}
            columnNames={[t('closeComparisonPanel.account'), t('closingBalanceCheck.close'), t('closingBalanceCheck.now'), t('closingBalanceCheck.difference')]}
            exportConfig={{
              filename: `balances-since-close-${month}.csv`,
              label: t('closingBalanceCheck.exportCsv'),
              // code and name in separate columns: an imported row can then be matched on either,
              // and the code is not also buried in the account cell (an account without a code is blank)
              headers: ['Code', 'Account', 'At the close', 'Now', 'Difference'],
              mapRow: row => [row.code ?? '', row.name, csvMoneyIn(currency)(row.atCloseCents), csvMoneyIn(currency)(row.nowCents), csvMoneyIn(currency)(row.differenceCents)],
            }}
            filteredEmptyState={<EmptyState title={t('closingBalanceCheck.noAccountMatchesYourSearch')} description={t('closingBalanceCheck.tryAnotherAccountNameCode')} />}
          />
          <p className="text-xs text-[var(--muted)]">{t('closingBalanceCheck.balancesDebitsPositiveCreditsNegative')}</p>
        </>
      )}
    </section>
  );
}

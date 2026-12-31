import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { runCommand } from '../../../lib/runCommand';
import { formatDate, formatCurrency } from '../../../lib/utils';
import { sourceLineKey, type AccountChoices, type LedgerRow, type SourceTrialBalance } from '../../../lib/importAcceptance';
import type { MigrationReadinessResult } from '../../../lib/migrationTrialBalanceProof';
import { accountsToPick, LEAVE_OUT, planOpening } from '../../../lib/openingFromTrialBalance';
import { isOpeningBalanceEquity } from '../../../lib/openingBalances';
import { RowTable } from '../../ui/RowTable';
import OpeningDocumentsDialog from '../../common/OpeningDocumentsDialog';
import { settingsImportWords } from '../../../locales/areas/settings-import';
import { useArea } from '../../../locales/useArea';

interface Props {
  workspaceId: string;
  date: string;
  source: SourceTrialBalance;
  ledger: LedgerRow[];
  proof: MigrationReadinessResult;
  choices: AccountChoices;
  onChoose: (line: string, accountId: string) => void;
  /** Something was recorded: read the books again. */
  onRecorded: () => void;
}

/** P2-6: what is left to do before the two programs agree, in the order it has to be done. */
export function MoveBooksSteps({ workspaceId, date, source, ledger, proof, choices, onChoose, onRecorded }: Props) {
  const t = useArea(settingsImportWords);
  const role = useCurrentRole();
  const accounts = useLedgerStore(s => s.accounts);
  const plan = useMemo(() => planOpening(source, accounts, ledger, choices), [source, accounts, ledger, choices]);
  const pickable = useMemo(() => accountsToPick(accounts), [accounts]);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState('');
  const [documents, setDocuments] = useState<'customer' | 'vendor' | null>(null);
  const money = (cents: number) => formatCurrency(cents, proof.currency);
  const label = (a: { code?: string; name: string }) => `${a.code ? `${a.code} ` : ''}${a.name}`;

  if (role !== 'owner' && role !== 'accountant') {
    return <p className="text-sm text-[var(--muted)]">{t('moveBooks.askOwner')}</p>;
  }
  const hasEquity = accounts.some(a => isOpeningBalanceEquity(a) && !a.isArchived);
  const unread = source.problems.length > 0 || source.totalDebitCents !== source.totalCreditCents;
  const mayRecord = !busy && !unread && hasEquity && plan.unknown.length === 0 && plan.balances.length > 0;

  const record = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await runCommand({
        path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/opening-balances`,
        method: 'POST',
        body: { date, balances: plan.balances },
      });
      const store = useAuthStore.getState();
      store.setWorkspaces(store.workspaces.map(w => (w.id === workspaceId ? { ...w, openingBalanceDate: date } : w)));
      toast.success(t('moveBooks.recorded'));
      onRecorded();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const owed = (['ar', 'ap'] as const).map(key => ({ key, check: proof.checks.find(c => c.key === key) }))
    .filter(({ check }) => check && check.differenceCents !== 0);

  return (
    <div className="space-y-5 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4" data-testid="move-books-steps">
      <h3 className="text-sm font-bold text-[var(--text)]">{t('moveBooks.whatIsLeft')}</h3>

      {plan.unknown.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm text-[var(--text)]">{t('moveBooks.unknownAccounts', { count: plan.unknown.length })}</p>
          <ul className="space-y-2">
            {plan.unknown.map(line => (
              <li key={sourceLineKey(line)} className="grid items-center gap-2 text-sm sm:grid-cols-[1fr_auto_1fr]">
                <bdi className="text-[var(--text)]">{label({ code: line.code, name: line.account })}</bdi>
                <span className="tabular-nums text-[var(--muted)]">{money(line.debitCents)}</span>
                <select
                  aria-label={t('moveBooks.accountFor', { account: line.account })}
                  value=""
                  onChange={e => onChoose(sourceLineKey(line), e.target.value)}
                  className="input-field min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-sm text-[var(--text)]"
                >
                  <option value="">{t('moveBooks.chooseAccount')}</option>
                  {pickable.map(a => <option key={a.id} value={a.id}>{label(a)}</option>)}
                  <option value={LEAVE_OUT}>{t('moveBooks.leaveOut')}</option>
                </select>
              </li>
            ))}
          </ul>
        </div>
      )}

      {plan.rows.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm text-[var(--text)]">{t('moveBooks.openingBalances', { date: formatDate(date) })}</p>
          {plan.hasResult && <p className="text-xs text-[var(--muted)]">{t('moveBooks.withResult')}</p>}
          {plan.hasStock && <p className="text-xs text-[var(--muted)]">{t('moveBooks.stockFirst')}</p>}
          <div className="max-h-[32rem] overflow-auto" role="region" aria-label={t('moveBooks.toRecord')} tabIndex={0}>{/* NOSONAR: S6845 — named, keyboard-scrollable list */}
            <RowTable
              caption={t('moveBooks.toRecord')}
              captionClassName="sr-only"
              tableClassName="w-full text-sm tabular-nums"
              headRowClassName="text-xs text-[var(--muted)]"
              bodyClassName=""
              rowClassName="border-t border-[var(--line)]"
              rows={plan.rows}
              rowKey={row => row.account.id}
              columns={[
                { header: t('importIifTransactions.account'), headClassName: 'text-start py-1', className: 'text-start font-normal py-1.5', cell: row => <bdi>{label(row.account)}</bdi> },
                { header: t('moveBooks.oldProgram'), align: 'right', headClassName: 'ps-3', className: 'ps-3 py-1.5', cell: row => money(row.sourceCents) },
                { header: t('moveBooks.alreadyHere'), align: 'right', headClassName: 'ps-3', className: 'ps-3 py-1.5', cell: row => money(row.hereCents) },
                { header: t('moveBooks.toRecord'), align: 'right', headClassName: 'ps-3', className: 'ps-3 py-1.5 font-semibold', cell: row => money(row.missingCents) },
              ]}
            />
          </div>
          {plan.unknown.length > 0 && <p className="text-xs text-[var(--muted)]">{t('moveBooks.chooseFirst')}</p>}
          {!hasEquity && <p className="text-xs text-[var(--neg)]">{t('moveBooks.needsEquityAccount')}</p>}
          {unread && <p className="text-xs text-[var(--neg)]">{t('moveBooks.fileHasProblems')}</p>}
          <button type="button" className="btn-tonal min-h-11 px-4 text-sm" disabled={!mayRecord} onClick={() => { void record(); }}>
            {busy ? t('moveBooks.recording') : t('moveBooks.record')}
          </button>
          {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
        </div>
      )}

      {owed.map(({ key, check }) => (
        <div key={key} className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-[var(--text)]">
            {t(key === 'ar' ? 'moveBooks.unpaidInvoices' : 'moveBooks.unpaidBills', { old: money(check?.sourceCents ?? 0), here: money(check?.ledgerCents ?? 0) })}
          </p>
          <button
            type="button"
            className="btn-tonal min-h-11 px-4 text-sm"
            disabled={plan.rows.length > 0 || plan.unknown.length > 0}
            title={plan.rows.length > 0 || plan.unknown.length > 0 ? t('moveBooks.afterOpening') : undefined}
            onClick={() => setDocuments(key === 'ar' ? 'customer' : 'vendor')}
          >
            {t(key === 'ar' ? 'moveBooks.addInvoices' : 'moveBooks.addBills')}
          </button>
        </div>
      ))}
      {documents && <OpeningDocumentsDialog side={documents} onClose={() => { setDocuments(null); onRecorded(); }} />}
    </div>
  );
}

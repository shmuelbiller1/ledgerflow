import { useMemo, useRef, useState } from 'react';
import { getIdToken } from '../../../firebase';
import { formatCurrency, formatDate } from '../../../lib/utils';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { readSourceTrialBalance, type AccountChoices, type SourceTrialBalance as AcceptanceSource } from '../../../lib/importAcceptance';
import { readReportFile, REPORT_FILES, trialBalanceDay } from '../../../lib/movedReports';
import { MoveBooksSteps } from './MoveBooksSteps';
import {
  evaluateMigrationReadiness,
  type ServerMigrationControlsSnapshot,
  type ServerTrialBalanceSnapshot,
} from '../../../lib/migrationTrialBalanceProof';
import { BRAND_NAME } from '../../../config/brand';
import { runCommand } from '../../../lib/runCommand';
import { RowTable } from '../../ui/RowTable';
import { settingsImportWords } from '../../../locales/areas/settings-import';
import FileField from '../../ui/FileField';
import ExpandableSection from '../../ui/ExpandableSection';
import { useArea } from '../../../locales/useArea';

type ServerMigrationResponse = ServerTrialBalanceSnapshot & {
  migrationControls?: ServerMigrationControlsSnapshot;
};

export function MigrationTrialBalanceProof({ workspaceId }: { workspaceId: string }) {
  const t = useArea(settingsImportWords);
  const bookCurrency = useBookCurrency();
  const [date, setDate] = useState('');
  const [sourceRows, setSourceRows] = useState<string[][] | null>(null);
  const [source, setSource] = useState<AcceptanceSource | null>(null);
  const [sourceFile, setSourceFile] = useState('');
  const [server, setServer] = useState<ServerMigrationResponse | null>(null);
  const [choices, setChoices] = useState<AccountChoices>({});
  const [error, setError] = useState('');
  const [figuresOpen, setFiguresOpen] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  // Each changed file/date or new comparison invalidates every prior async result.
  // The parent keys this component by workspaceId so switching books also unmounts it.
  const requestSeq = useRef(0);
  const compared = useMemo(() => {
    if (!sourceRows || !server) return null;
    try {
      return { proof: evaluateMigrationReadiness(sourceRows, server, bookCurrency, choices), problem: '' };
    } catch (cause) {
      return { proof: null, problem: cause instanceof Error ? cause.message : String(cause) };
    }
  }, [sourceRows, server, bookCurrency, choices]);
  const proof = compared?.proof ?? null;
  const shownError = error || compared?.problem || '';

  const readSource = async (file?: File) => {
    const seq = ++requestSeq.current;
    setSourceRows(null);
    setSource(null);
    setServer(null);
    setChoices({});
    setError('');
    setSourceFile('');
    setBusy(false);
    if (!file) return;
    try {
      if (file.size > 2_000_000) throw new Error(t('migrationTrialBalanceProof.trialBalanceFileExceeds2'));
      const rows = await readReportFile(file);
      if (seq !== requestSeq.current) return;
      const parsed = readSourceTrialBalance(rows, bookCurrency);
      if (parsed.lines.length === 0) {
        throw new Error(parsed.problems[0] || t('migrationTrialBalanceProof.expectedTrialBalanceColumnsAccount'));
      }
      setSourceRows(rows);
      setSource(parsed);
      setSourceFile(file.name);
      const day = trialBalanceDay(rows);
      if (day) setDate(day);
    } catch (cause) {
      if (seq !== requestSeq.current) return;
      setError(cause instanceof Error ? cause.message : t('migrationTrialBalanceProof.cannotReadSourceTrialBalance'));
    }
  };

  const changeDate = (next: string) => {
    ++requestSeq.current;
    setDate(next);
    setServer(null);
    setError('');
    setBusy(false);
  };

  const compare = async () => {
    if (!source || !workspaceId || !date) return;
    const seq = ++requestSeq.current;
    setBusy(true);
    setError('');
    try {
      const token = await getIdToken();
      if (seq !== requestSeq.current) return;
      if (!token) throw new Error(t('migrationTrialBalanceProof.signAgainBeforeReadingServer'));
      const query = new URLSearchParams({
        workspaceId,
        asOfDate: date,
        includeMigrationControls: '1',
      });
      const data = await runCommand<ServerMigrationResponse>({ path: `/api/v1/reports/trial-balance?${query}` });
      if (seq !== requestSeq.current) return;
      setServer(data);
    } catch (cause) {
      if (seq !== requestSeq.current) return;
      setServer(null); // figures that could not be read again are not shown as today's
      setError(cause instanceof Error ? cause.message : t('migrationTrialBalanceProof.comparisonFailed'));
    } finally {
      if (seq === requestSeq.current) setBusy(false);
    }
  };

  const stepsLeft = Boolean(proof && !proof.ready && proof.hasServerControls && source && server);
  const activeCurrency = proof?.currency || bookCurrency;
  const amount = (cents: number | null) => (cents === null ? '—' : formatCurrency(cents, activeCurrency));

  const summaryRows = proof
    ? [
        {
          id: 'debits',
          measure: t('migrationTrialBalanceProof.debits'),
          source: amount(proof.sourceDebitCents),
          ledger: amount(proof.ledgerDebitCents),
          difference: amount(proof.debitDifferenceCents),
        },
        {
          id: 'credits',
          measure: t('migrationTrialBalanceProof.credits'),
          source: amount(proof.sourceCreditCents),
          ledger: amount(proof.ledgerCreditCents),
          difference: amount(proof.creditDifferenceCents),
        },
        ...proof.checks
          .filter(c => c.key !== 'trial-balance')
          .map(c => ({
            id: c.key,
            measure: c.label,
            source: amount(c.sourceCents),
            ledger: amount(c.ledgerCents),
            difference: amount(c.differenceCents),
          })),
      ]
    : [];

  return (
    <section className="ledger-card rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-4" aria-labelledby="migration-proof-title">
      <div>
        <h2 id="migration-proof-title" className="text-lg font-bold text-[var(--text)]">{t('migrationTrialBalanceProof.migrationBalanceControlVerification')}</h2>
        <p className="text-sm text-[var(--muted)]">
          {t('migrationTrialBalanceProof.uploadQuickbooksXeroCsvTrial', { product: BRAND_NAME })}
        </p>
      </div>
      <p className="text-xs text-[var(--muted)]">
        {t('migrationTrialBalanceProof.useSameCompanyBookCurrency', { activeCurrency })}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-medium text-[var(--text)]">{t('migrationTrialBalanceProof.sourceTrialBalanceCsvQuickbooks')}
          <FileField
            accept={REPORT_FILES}
            className="mt-1"
            onChange={e => { void readSource(e.target.files?.[0]); e.target.value = ''; }}
          />
        </label>
        <label className="text-sm font-medium text-[var(--text)]">{t('migrationTrialBalanceProof.bothBooksAs')}
          <input
            type="date"
            value={date}
            onChange={e => changeDate(e.target.value)}
            className="input-field mt-1 block w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-2 text-[var(--text)]"
          />
        </label>
      </div>
      {source && (
        <p className="text-xs text-[var(--muted)]">
          {t('migrationTrialBalanceProof.accountsSourceDebitsCredits', { sourceFile, count: source.lines.length, amount: amount(source.totalDebitCents), amount2: amount(source.totalCreditCents) })}
        </p>
      )}
      <button
        type="button"
        disabled={!source || !date || busy || !workspaceId}
        onClick={() => { void compare(); }}
        className="rounded-lg border border-[var(--line)] bg-[var(--panel)] px-4 py-2 text-sm font-semibold text-[var(--text)] disabled:opacity-50"
      >
        {busy ? t('migrationTrialBalanceProof.readingServerFigures') : t('migrationTrialBalanceProof.compareSavedTrialBalances')}
      </button>
      {shownError && <p role="alert" className="text-sm text-[var(--neg)]">{t('migrationTrialBalanceProof.comparisonUnavailable', { error: shownError })}</p>}
      {proof && (
        <div className="space-y-3" aria-live="polite">
          {proof.ready ? (
            <p
              role="status"
              data-testid="migration-ready-banner"
              className="rounded-xl border border-[var(--pos)]/30/40 bg-[var(--pos)]/10 px-3 py-2 font-semibold text-sm text-[var(--pos)] dark:text-[var(--pos)]"
            >
              {t('migrationTrialBalanceProof.youReadyEveryAccountAll', { product: BRAND_NAME, date: formatDate(date) })}
            </p>
          ) : (
            <p role="status" className="font-semibold text-sm text-[var(--text)]">
              {!proof.hasServerControls && proof.tbMatch ? t('migrationTrialBalanceProof.trialBalanceFiguresMatchAccount') : t('migrationTrialBalanceProof.notReadyYetMigrationDifferences')}
            </p>
          )}
          {proof.problems.map(problem => (
            <p key={problem} className="text-xs text-[var(--neg)]">{problem}</p>
          ))}
          {stepsLeft && source && server && (
            <MoveBooksSteps
              workspaceId={workspaceId}
              date={date}
              source={source}
              ledger={server.accounts}
              proof={proof}
              choices={choices}
              onChoose={(line, accountId) => setChoices(current => ({ ...current, [line]: accountId }))}
              onRecorded={() => { void compare(); }}
            />
          )}
          <ExpandableSection title={t('moveBooks.everyFigure')} open={figuresOpen ?? !stepsLeft} onOpenChange={setFiguresOpen} bodyClassName="space-y-3 p-4">
            <div className="overflow-x-auto" role="region" aria-label={t('migrationTrialBalanceProof.trialBalanceComparison')} tabIndex={0}>{/* NOSONAR: S6845 — named, keyboard-scrollable schedule */}
              <RowTable
                caption={<>{t('migrationTrialBalanceProof.sourceVersusMigrationTotals', { product: BRAND_NAME })}</>}
                captionClassName="sr-only"
                tableClassName="w-full text-sm tabular-nums"
                headRowClassName=""
                bodyClassName=""
                rowClassName="border-t border-[var(--line)]"
                rows={summaryRows}
                rowKey={(row) => row.id}
                columns={[
                  { header: t('migrationTrialBalanceProof.measure'), headClassName: 'text-left py-2', className: 'text-left py-2', cell: (row) => row.measure },
                  { header: t('migrationTrialBalanceProof.source'), headClassName: 'text-right py-2 ps-3', className: 'text-right ps-3', cell: (row) => row.source },
                  { header: BRAND_NAME, headClassName: 'text-right py-2 ps-3', className: 'text-right ps-3', cell: (row) => row.ledger },
                  { header: t('migrationTrialBalanceProof.difference'), headClassName: 'text-right py-2 ps-3', className: 'text-right ps-3', cell: (row) => row.difference },
                ]}
              />
            </div>
            {proof.subledgerControls && (proof.subledgerControls.openArCount > 0 || proof.subledgerControls.openApCount > 0) && (
              <p className="text-xs text-[var(--muted)]" data-testid="migration-subledger-summary">
                {t('migrationTrialBalanceProof.openDocumentsRP', { date: formatDate(date), amount: amount(proof.subledgerControls.openArCents), openArCount: proof.subledgerControls.openArCount, amount2: amount(proof.subledgerControls.openApCents), openApCount: proof.subledgerControls.openApCount })}
              </p>
            )}
            {proof.differences.length > 0 && (
              <div className="max-h-60 overflow-auto">
                <RowTable
                  rowHeaderColumn={false}
                  rowClassName="border-t border-[var(--line)]"
                  caption={<>{t('migrationTrialBalanceProof.accountsDiscrepancies')}</>}
                  rows={proof.differences}
                  rowKey={(row) => row.accountId || row.label}
                  tableClassName="w-full text-xs tabular-nums"
                  headRowClassName=""
                  bodyClassName=""
                  columns={[
                    { header: t('importIifTransactions.account'), className: 'py-2', headClassName: 'text-left', cell: (row) => row.label },
                    { header: t('migrationTrialBalanceProof.reason'), headClassName: 'text-left', cell: (row) => row.why || t('migrationTrialBalanceProof.plainDifference') },
                    { header: t('migrationTrialBalanceProof.difference'), align: 'right', headClassName: '', cell: (row) => amount(row.differenceCents) },
                  ]}
                />
              </div>
            )}
          </ExpandableSection>
          {!proof.ready && (
            <p className="text-xs font-semibold text-[var(--text)]">
              {t('migrationTrialBalanceProof.financialMigrationNotVerifiedResolve')}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

import React, { useMemo } from 'react';
import { Download } from 'lucide-react';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { useReportText } from '../../../components/reporting/useReportText';
import { formatCurrency } from '../../../lib/utils';
import { entriesByValueCode } from '../../../lib/labelShares';
import { downloadCsv } from '../../../lib/csvExport';
import {
  buildConsolidatedStatement,
  ELIMINATED_LINE_LABEL,
  type ConsolidatedKind,
  type ConsolidatedStatement,
  type ConsolidationCompany,
  type IntercompanyPair,
} from '../domain/consolidation';

export interface ConsolidatedReportViewProps {
  kind: ConsolidatedKind;
  startDate?: string;
  endDate?: string;
  /** `'all'` uses every company (world value) in the workspace; an array narrows the consolidated group. */
  selectedCompanyIds?: 'all' | string[];
}

function centsText(cents: number): string {
  return (cents / 100).toFixed(2);
}

export default function ConsolidatedReportView({ kind, startDate, endDate, selectedCompanyIds = 'all' }: ConsolidatedReportViewProps) {
  const reportText = useReportText();
  const workspace = useAuthStore(s => s.getCurrentWorkspace?.());
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const fallbackCurrency = useBookCurrency();

  const worldAxisId = useMemo(() => {
    const dims = (workspace?.dimensions || []) as Array<{ id?: string; isWorld?: boolean }>;
    return dims.find(d => d.isWorld)?.id || 'world';
  }, [workspace?.dimensions]);
  const worldNodes = useMemo(
    () => (dimensionNodes || []).filter(node => node.dimensionId === worldAxisId && node.status !== 'archived'),
    [dimensionNodes, worldAxisId],
  );
  const companies = useMemo<ConsolidationCompany[]>(() => {
    const all = worldNodes.map(node => ({ id: node.id, name: node.description || node.id }));
    if (selectedCompanyIds === 'all') return all;
    const wanted = new Set(selectedCompanyIds.map(id => id.normalize('NFC').toLowerCase().trim()));
    return all.filter(company => wanted.has(company.id.normalize('NFC').toLowerCase().trim()));
  }, [worldNodes, selectedCompanyIds]);
  const currency = workspace?.currency || fallbackCurrency || 'USD';
  const normalizedTransactions = useMemo(
    () => entriesByValueCode(transactions || [], worldAxisId, worldNodes),
    [transactions, worldAxisId, worldNodes],
  );
  const statement = useMemo(() => buildConsolidatedStatement({
    kind, accounts: accounts || [], transactions: normalizedTransactions, companies,
    currency, worldAxis: worldAxisId, nodes: worldNodes, startDate, endDate,
  }), [kind, accounts, normalizedTransactions, companies, currency, worldAxisId, worldNodes, startDate, endDate]);

  const money = (cents: number) => formatCurrency(cents, statement.currency);
  const title = kind === 'balance-sheet'
    ? reportText('r.consolidated-balance-sheet', 'Consolidated balance sheet')
    : kind === 'profit-and-loss'
      ? reportText('r.consolidated-profit-and-loss', 'Consolidated profit and loss')
      : kind === 'cash-flow'
        ? reportText('r.consolidated-cash-flow', 'Consolidated cash flow')
        : reportText('r.consolidated-trial-balance', 'Consolidated trial balance');

  const visibleLines = statement.lines.filter(line =>
    line.gross !== 0 || line.elimination !== 0 || Object.values(line.byCompany).some(value => value !== 0));

  const totalRows = (() => {
    const row = (labelKey: string, fallback: string, totalKey: string) => {
      const total = statement.totals[totalKey];
      if (!total) return null;
      return { key: totalKey, label: reportText(labelKey, fallback), total };
    };
    if (kind === 'balance-sheet') return [
      row('r.consolidated-total-assets', 'Total assets', 'totalAssets'),
      row('r.consolidated-total-liabilities', 'Total liabilities', 'totalLiabilities'),
      row('r.consolidated-total-equity', 'Total equity', 'totalEquity'),
      row('r.consolidated-net-income', 'Net income', 'netIncome'),
    ].filter(Boolean) as NonNullable<ReturnType<typeof row>>[];
    if (kind === 'profit-and-loss') return [
      row('r.consolidated-total-income', 'Total income', 'income'),
      row('r.consolidated-total-cogs', 'Total cost of goods sold', 'cogs'),
      row('r.consolidated-gross-profit', 'Gross profit', 'grossProfit'),
      row('r.consolidated-total-expenses', 'Total expenses', 'expense'),
      row('r.consolidated-net-income', 'Net income', 'netIncome'),
    ].filter(Boolean) as NonNullable<ReturnType<typeof row>>[];
    if (kind === 'trial-balance') return [
      row('r.consolidated-total-debit', 'Total debit', 'totalDebit'),
      row('r.consolidated-total-credit', 'Total credit', 'totalCredit'),
    ].filter(Boolean) as NonNullable<ReturnType<typeof row>>[];
    return [
      row('r.consolidated-operating', 'Operating activities', 'operating'),
      row('r.consolidated-investing', 'Investing activities', 'investing'),
      row('r.consolidated-financing', 'Financing activities', 'financing'),
      row('r.consolidated-net-change', 'Net change in cash', 'netChange'),
    ].filter(Boolean) as NonNullable<ReturnType<typeof row>>[];
  })();

  const mismatchSentence = (pair: IntercompanyPair) => reportText('r.ic-pair-detail', '{companyA} says due from {companyB}: {dueFrom}; {companyB} says due to {companyA}: {dueTo}; difference {difference}.')
    .replace('{companyA}', pair.companyAName).replaceAll('{companyB}', pair.companyBName)
    .replace('{companyA}', pair.companyAName)
    .replace('{dueFrom}', money(pair.dueFromCents)).replace('{dueTo}', money(pair.dueToCents))
    .replace('{difference}', `${money(Math.abs(pair.differenceCents))} ${statement.currency}`);

  const exportCsv = () => {
    const headers = [
      reportText('r.consolidated-line', 'Line'),
      ...statement.companies.map(company => company.name),
      reportText('r.consolidated-gross', 'Gross'),
      reportText('r.consolidated-eliminated', 'Eliminated'),
      reportText('r.consolidated-total', 'Consolidated'),
    ];
    const rows: Array<Array<string | number>> = [];
    for (const line of visibleLines) {
      rows.push([
        line.code ? `${line.code} ${line.label}` : line.label,
        ...statement.companies.map(company => centsText(line.byCompany[company.id.normalize('NFC').toLowerCase().trim()] || 0)),
        centsText(line.gross), centsText(line.elimination), centsText(line.consolidated),
      ]);
    }
    if (statement.eliminationLine.amountCents !== 0) {
      rows.push([ELIMINATED_LINE_LABEL, ...statement.companies.map(() => '0.00'), '0.00', centsText(statement.eliminationLine.amountCents), centsText(-statement.eliminationLine.amountCents)]);
    }
    for (const { label, total } of totalRows) {
      rows.push([label, ...statement.companies.map(company => centsText(total.byCompany[company.id.normalize('NFC').toLowerCase().trim()] || 0)), centsText(total.gross), centsText(total.elimination), centsText(total.consolidated)]);
    }
    rows.push([]);
    rows.push([`${reportText('r.consolidated-currency-note', 'All amounts are in {currency}; no currency conversion is applied.')}`.replace('{currency}', statement.currency)]);
    for (const pair of statement.pairs) rows.push([mismatchSentence(pair)]);
    if (statement.balanceCheck && !statement.balanceCheck.balanced) {
      rows.push([reportText('r.consolidated-balance-difference', 'Consolidated balance sheet does not balance. Difference: {difference} {currency}.')
        .replace('{difference}', money(statement.balanceCheck.differenceCents)).replace('{currency}', statement.currency)]);
    }
    downloadCsv(`consolidated-${kind}-${startDate || 'start'}-${endDate || 'end'}.csv`, headers, rows);
  };

  return (
    <section data-testid="consolidated-report" className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[var(--text)]">{title}</h2>
          <p className="text-xs text-[var(--muted)]">
            {reportText('r.consolidated-currency-note', 'All amounts are in {currency}; no currency conversion is applied.').replace('{currency}', statement.currency)}
          </p>
        </div>
        <button type="button" onClick={exportCsv} className="btn-tonal min-h-11 px-3 rounded-md text-sm">
          <Download size={14} aria-hidden="true" /> {reportText('action.exportCsv', 'Export CSV')}
        </button>
      </div>

      {companies.length === 0 && (
        <p role="status" className="text-sm text-[var(--muted)]">
          {reportText('r.consolidated-no-companies', 'No companies are selected for the consolidated view.')}
        </p>
      )}

      {statement.balanceCheck && !statement.balanceCheck.balanced && (
        <div role="alert" data-testid="consolidated-balance-alert" className="rounded-lg border border-[var(--neg)]/50 bg-[var(--neg)]/10 p-3 text-sm text-[var(--neg)]">
          <p className="font-bold">
            {reportText('r.consolidated-balance-difference', 'Consolidated balance sheet does not balance. Difference: {difference} {currency}.')
              .replace('{difference}', money(statement.balanceCheck.differenceCents))
              .replace('{currency}', statement.currency)}
          </p>
          <p>
            {reportText('r.consolidated-assets-vs-claims', 'Assets: {assets} {currency}; liabilities and equity: {claims} {currency}.')
              .replace('{assets}', money(statement.balanceCheck.totalAssetsCents))
              .replace('{claims}', money(statement.balanceCheck.totalLiabilitiesAndEquityCents))
              .replaceAll('{currency}', statement.currency)}
          </p>
          {statement.mismatches.length > 0 && (
            <ul className="list-disc ps-5">
              {statement.mismatches.map(pair => <li key={`${pair.companyA}|${pair.companyB}`}>{mismatchSentence(pair)}</li>)}
            </ul>
          )}
        </div>
      )}

      {kind === 'balance-sheet' && statement.balanceCheck && statement.mismatches.length > 0 && (
        <p role="status" data-testid="consolidated-pair-warning" className="text-sm text-[var(--warn)]">
          {reportText('r.consolidated-pairs-differ', 'Some company pairs do not agree on what is owed; the difference stays in the statement and is listed below.')}
        </p>
      )}

      {statement.pairs.length > 0 && (
        <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
          <h3 className="text-sm font-bold text-[var(--text)]">{reportText('r.consolidated-mismatch-report', 'Due to/from mismatch report')}</h3>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-[var(--line)] text-start">
                  <th className="p-2 text-start">{reportText('r.consolidated-company-a', 'Company A')}</th>
                  <th className="p-2 text-start">{reportText('r.consolidated-company-b', 'Company B')}</th>
                  <th className="p-2 text-end">{reportText('r.consolidated-due-from', 'Due from')}</th>
                  <th className="p-2 text-end">{reportText('r.consolidated-due-to', 'Due to')}</th>
                  <th className="p-2 text-end">{reportText('r.consolidated-difference', 'Difference')}</th>
                  <th className="p-2 text-start">{reportText('r.consolidated-status', 'Status')}</th>
                </tr>
              </thead>
              <tbody>
                {statement.pairs.map(pair => {
                  const status = !pair.bothMarked
                    ? reportText('r.consolidated-status-incomplete', 'One side is not marked')
                    : pair.withinTolerance
                      ? reportText('r.consolidated-status-matched', 'Agrees')
                      : reportText('r.consolidated-status-differs', 'Does not agree');
                  return (
                    <tr key={`${pair.companyA}|${pair.companyB}`} className="border-b border-[var(--line)]/60">
                      <td className="p-2"><bdi>{pair.companyAName}</bdi></td>
                      <td className="p-2"><bdi>{pair.companyBName}</bdi></td>
                      <td className="p-2 text-end tabular-nums">{money(pair.dueFromCents)}</td>
                      <td className="p-2 text-end tabular-nums">{money(pair.dueToCents)}</td>
                      <td className="p-2 text-end tabular-nums">{money(pair.differenceCents)}</td>
                      <td className="p-2">{status}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {companies.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--surface)]">
          <table className="w-full text-xs" data-testid="consolidated-table">
            <thead>
              <tr className="border-b border-[var(--line)] bg-[var(--ink)] text-[var(--muted)]">
                <th className="p-2 text-start">{reportText('r.consolidated-line', 'Line')}</th>
                {statement.companies.map(company => <th key={company.id} className="p-2 text-end">{company.name}</th>)}
                <th className="p-2 text-end">{reportText('r.consolidated-gross', 'Gross')}</th>
                <th className="p-2 text-end">{reportText('r.consolidated-eliminated', 'Eliminated')}</th>
                <th className="p-2 text-end">{reportText('r.consolidated-total', 'Consolidated')}</th>
              </tr>
            </thead>
            <tbody>
              {visibleLines.map(line => (
                <tr key={line.id} className="border-b border-[var(--line)]/60">
                  <td className="p-2 font-medium text-[var(--text)]"><bdi>{line.code ? `${line.code} · ` : ''}{line.label}</bdi></td>
                  {statement.companies.map(company => (
                    <td key={company.id} className="p-2 text-end tabular-nums">{money(line.byCompany[company.id.normalize('NFC').toLowerCase().trim()] || 0)}</td>
                  ))}
                  <td className="p-2 text-end tabular-nums">{money(line.gross)}</td>
                  <td className="p-2 text-end tabular-nums text-[var(--muted)]">{line.elimination ? money(-line.elimination) : money(0)}</td>
                  <td className="p-2 text-end font-bold tabular-nums">{money(line.consolidated)}</td>
                </tr>
              ))}
              {(kind === 'balance-sheet' || kind === 'trial-balance' || statement.eliminationLine.amountCents !== 0) && (
                <tr data-testid="consolidated-eliminated-line" className="border-b border-[var(--line)] bg-[var(--ink)]/40 font-bold">
                  <td className="p-2 text-[var(--text)]">{reportText('r.consolidated-eliminated-line', ELIMINATED_LINE_LABEL)}</td>
                  {statement.companies.map(company => <td key={company.id} className="p-2 text-end tabular-nums">—</td>)}
                  <td className="p-2 text-end tabular-nums">—</td>
                  <td className="p-2 text-end tabular-nums">{money(statement.eliminationLine.amountCents)}</td>
                  <td className="p-2 text-end tabular-nums">{money(-statement.eliminationLine.amountCents)}</td>
                </tr>
              )}
              {totalRows.map(({ key, label, total }) => (
                <tr key={key} className="border-b border-[var(--line)] bg-[var(--ink)]/60 font-bold">
                  <td className="p-2 text-[var(--text)]">{label}</td>
                  {statement.companies.map(company => (
                    <td key={company.id} className="p-2 text-end tabular-nums">{money(total.byCompany[company.id.normalize('NFC').toLowerCase().trim()] || 0)}</td>
                  ))}
                  <td className="p-2 text-end tabular-nums">{money(total.gross)}</td>
                  <td className="p-2 text-end tabular-nums">{total.elimination ? money(-total.elimination) : money(0)}</td>
                  <td className="p-2 text-end tabular-nums">{money(total.consolidated)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {kind === 'trial-balance' && statement.trialBalanceBalanced !== undefined && (
        <p role="status" className={statement.trialBalanceBalanced ? 'text-sm text-[var(--pos)]' : 'text-sm font-bold text-[var(--neg)]'}>
          {statement.trialBalanceBalanced
            ? reportText('r.consolidated-trial-balance-balances', 'The consolidated trial balance balances after elimination.')
            : reportText('r.consolidated-trial-balance-differs', 'The consolidated trial balance does not balance after elimination.')}
        </p>
      )}
    </section>
  );
}

import React, { useMemo } from 'react';
import { AlertTriangle, CheckCircle2, Download } from 'lucide-react';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { LoadedEntriesOnlyNote } from '../common/LoadedEntriesOnlyNote';
import ChartFrame, { type ChartSeries } from '../charts/ChartFrame';
import FinancialSeriesPlot from '../charts/FinancialSeriesPlot';
import { AnomalyDetector } from '../../lib/algorithms';
import { downloadCsv } from '../../lib/csvExport';
import { minorToMajor } from '../../lib/currencyMinorUnits';
import { ledgerComplianceStats } from '../../lib/forensicChecks';
import { isPostable, baseAbsoluteTotal } from '../../lib/txFilters';
import { cn, getLocalDateISO } from '../../lib/utils';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { useSharedReportText } from './reportTextShared';

const DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
/** Fewer entries than this say nothing about first digits. */
const ENOUGH = 50;
/** The spread differs when chance alone would give a difference this large less than once in twenty times. */
const DIFFERS = 0.95;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Quick checks of the entries: lines that do not add up, entries without a project, possible doubles, and the first-digit test. */
export default function ForensicAuditor({ isEmbedded = false }: { isEmbedded?: boolean }) {
  const words = useArea(reportingWords);
  const reportText = useSharedReportText();
  const bookCurrency = useBookCurrency();
  const transactions = useLedgerStore(s => s.transactions);

  const amounts = useMemo(() => transactions.filter(isPostable).map(t => minorToMajor(baseAbsoluteTotal(t, bookCurrency), bookCurrency)).filter(a => a > 0), [transactions, bookCurrency]);
  const digits = useMemo(() => (amounts.length < ENOUGH ? null : AnomalyDetector.detectBenfordAnomaly(amounts)), [amounts]);
  // `words` is a dependency because the labels come out in the screen's language
  const checks = useMemo(() => { void words; return ledgerComplianceStats(transactions); }, [words, transactions]);

  const rows = DIGITS.map(d => ({ id: String(d), label: String(d), actual: digits ? round1((digits.distribution[d - 1] || 0) * 100) : 0, usual: round1(Math.log10(1 + 1 / d) * 100) }));
  const series: ChartSeries[] = [
    { key: 'actual', name: words('forensicAuditor.yourEntries'), unit: 'percent' },
    { key: 'usual', name: words('forensicAuditor.usualSpread'), unit: 'percent' },
  ];
  const result = !digits
    ? words('forensicAuditor.tooFewEntries', { count: amounts.length, needed: ENOUGH })
    : digits.score > DIFFERS ? words('forensicAuditor.differs') : words('forensicAuditor.closeToUsual');

  const download = () => downloadCsv(`entry-checks-${getLocalDateISO()}.csv`,
    [words('forensicAuditor.check'), words('forensicAuditor.result')],
    [
      ...checks.map(c => [c.label, c.count]),
      [words('forensicAuditor.firstDigits'), result],
      ...(digits ? rows.map(r => [words('forensicAuditor.digitRow', { digit: r.label, usual: r.usual }), `${r.actual}%`]) : []),
    ]);

  return (
    <div className={cn('bg-[var(--surface)] space-y-6', !isEmbedded && 'p-6 md:p-8 border border-[var(--line)] rounded-xl')}>
      <LoadedEntriesOnlyNote testId="forensic-auditor-loaded-only" what={reportText('r.these-scans', 'these scans')} />
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-[var(--text)]">{words('forensicAuditor.title')}</h2>
          <p className="text-sm text-[var(--muted)] mt-1">{words('forensicAuditor.intro')}</p>
        </div>
        <button type="button" onClick={download} className="min-h-11 px-4 inline-flex items-center gap-2 border border-[var(--line)] rounded-lg text-sm font-semibold text-[var(--text)] shrink-0">
          <Download aria-hidden="true" size={16} />{words('forensicAuditor.download')}
        </button>
      </div>

      <ul className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {checks.map(check => (
          <li key={check.label} className="p-4 border border-[var(--line)] rounded-xl flex items-start gap-3">
            {check.count === 0
              ? <CheckCircle2 aria-hidden="true" size={18} className="text-[var(--pos)] shrink-0 mt-1" />
              : <AlertTriangle aria-hidden="true" size={18} className={cn('shrink-0 mt-1', check.status === 'fail' ? 'text-[var(--neg)]' : 'text-[var(--warn)]')} />}
            <div>
              <p className="text-xl font-bold tabular-nums text-[var(--text)]">{check.count}</p>
              <p className="text-sm text-[var(--muted)]">{check.label}</p>
            </div>
          </li>
        ))}
      </ul>

      <section aria-label={words('forensicAuditor.firstDigits')} className="space-y-3">
        <p role="status" className="text-sm text-[var(--text)]">{result}</p>
        {digits && (
          <ChartFrame chartId="first-digits" title={words('forensicAuditor.firstDigits')} rows={rows} series={series}>
            {controls => <FinancialSeriesPlot {...controls} series={series} axis="percent" />}
          </ChartFrame>
        )}
        <p className="text-sm text-[var(--muted)]">{words('forensicAuditor.firstDigitsWhat')}</p>
      </section>
    </div>
  );
}

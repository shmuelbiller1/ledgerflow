import { useLedgerStore } from '../../stores/useLedgerStore';
import { documentCurrencies, formatRate } from '../../lib/exchangeRates';
import type { ReadingCurrency } from '../../hooks/useReadingCurrency';
import { useReportText, fill } from './useReportText';
import { useReportDates } from './useReportDates';

/** The picker beside the period: which currency the report is shown in (ANY-9). */
export function ReadingCurrencyPicker({ reading }: { reading: ReadingCurrency }) {
  const reportText = useReportText();
  const nodes = useLedgerStore(s => s.dimensionNodes);
  if (!reading.offered) return null;
  const used = (nodes || []).map(n => ({ currency: n.defaultCurrency || undefined }));
  return (
    <select
      value={reading.currency}
      onChange={e => reading.pick(e.target.value)}
      aria-label={reportText('r.show-in-currency', 'Show in currency')}
      className="input-field px-2.5 py-1 bg-[var(--surface)] border border-[var(--line)] rounded-lg text-xs font-bold text-[var(--text)] hover:border-[var(--brass-line)]"
    >
      {documentCurrencies(reading.home, reading.currency, used).map(code => <option key={code} value={code}>{code}</option>)}
    </select>
  );
}

/** Says, on screen and on paper, that the figures are converted, at which rate and of which day. */
export function ReadingCurrencyNote({ reading }: { reading: ReadingCurrency }) {
  const reportText = useReportText();
  const { dateText } = useReportDates();
  const { home, currency, rate, looking, typed, day } = reading;
  if (currency === home) return null;
  const words = { home, currency, date: dateText(day) };
  const own = typed.trim() !== '' && rate !== null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--muted)]" data-testid="reading-currency-note">
      <p role="status" className="min-w-0 flex-1 basis-64">
        {looking && fill(reportText('r.reading-looking', 'Looking up the rate of {date}. Until then the report is in {home}.'), words)}
        {!looking && rate === null && fill(reportText('r.reading-no-rate', 'No rate for {currency} on {date}, so the report is still in {home}. Type the rate to use.'), words)}
        {rate !== null && fill(own
          ? reportText('r.reading-typed', 'Shown in {currency} at 1 {home} = {rate} {currency}, the rate you typed. An estimate: the books, downloaded files and the entries behind a figure stay in {home}.')
          : reportText('r.reading-shown', 'Shown in {currency} at 1 {home} = {rate} {currency}, the rate of {date}. An estimate: the books, downloaded files and the entries behind a figure stay in {home}.'),
        { ...words, rate: formatRate(rate) })}
      </p>
      <label data-print-hide className="flex items-center gap-2 text-xs print:hidden">
        {fill(reportText('r.reading-rate', '1 {home} in {currency}'), words)}
        <input
          inputMode="decimal"
          value={typed}
          placeholder={rate === null ? '' : formatRate(rate)}
          onChange={e => reading.typeRate(e.target.value)}
          className="input-field min-h-11 w-28 rounded border border-[var(--line)] bg-[var(--panel)] px-2 text-right font-mono text-[var(--text)]"
        />
      </label>
    </div>
  );
}

/**
 * The expected-money forecast (docs/design/CRM.md §4). Pure: it reads no data and fetches no rate.
 *
 * Only open deals count. Rows are grouped by month of expected close, then stage, then currency.
 * Every row is `kind: 'expected'`, so expected money never shares a total with real money.
 * Conversion happens only when the caller names the target currency and passes the exact rate
 * for that pair. A missing or non-positive rate sets `missingRate: true`; the row stays in its
 * own currency and no rate is invented.
 */
import { convertMinorUnits } from '../../../lib/currencyMinorUnits';
import { companyScopeFor, visibleDeals, type CompanyScope } from './companyScope';
import { isClosedStage, type Deal } from '../model';

export type ForecastRate = { from: string; to: string; rate: number }; // 1 unit of `from` = rate units of `to`

export interface ForecastInput {
  deals: readonly Deal[];
  stages: Array<{ id: string; name?: string }>;
  scope: CompanyScope;
  /** YYYY-MM, inclusive. */
  months: { from: string; to: string };
  conversion?: { targetCurrency: string; rates: readonly ForecastRate[] };
  /** Workspace row, for the default person scope. Omit when `scope` is already given. */
  workspace?: Record<string, unknown>;
  caller?: 'person' | 'assistant';
}

export interface ForecastRow {
  month: string | 'no-date';
  stageId: string;
  currency: string;
  count: number;
  expectedCents: number;
  kind: 'expected';
  converted?: { currency: string; rate: number; amountCents: number };
  missingRate?: true;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function monthOf(deal: Pick<Deal, 'expectedCloseDate'>): string | 'no-date' {
  const day = String(deal.expectedCloseDate || '');
  return /^\d{4}-\d{2}/.test(day) ? day.slice(0, 7) : 'no-date';
}

/** Exact rate for a currency pair from the caller's own list; undefined when none was stated. */
export function statedRate(from: string, to: string, rates: readonly ForecastRate[] | undefined): number | undefined {
  if (from.toUpperCase() === to.toUpperCase()) {
    const same = rates?.find(entry => entry.from.toUpperCase() === from.toUpperCase() && entry.to.toUpperCase() === to.toUpperCase());
    if (same) return Number.isFinite(same.rate) && same.rate > 0 ? same.rate : undefined;
    return 1;
  }
  const found = rates?.find(entry => entry.from.toUpperCase() === from.toUpperCase() && entry.to.toUpperCase() === to.toUpperCase());
  return found && Number.isFinite(found.rate) && found.rate > 0 ? found.rate : undefined;
}

/** Open deals only, in company scope, inside the month range, grouped by month, stage and currency. */
export function forecastRows(input: ForecastInput): ForecastRow[] {
  const scope = input.scope !== undefined ? input.scope : companyScopeFor(input.workspace, input.caller ?? 'person');
  const from = String(input.months?.from || '');
  const to = String(input.months?.to || '');
  const ranged = MONTH.test(from) && MONTH.test(to);
  const rows = new Map<string, ForecastRow>();
  for (const deal of visibleDeals(input.deals, scope)) {
    if (isClosedStage(deal.stage)) continue;
    const month = monthOf(deal);
    if (ranged && month !== 'no-date' && (month < from || month > to)) continue;
    if (ranged && month === 'no-date') continue;
    const amount = Number(deal.expectedAmountCents);
    if (!Number.isSafeInteger(amount)) continue;
    const currency = String(deal.currency || '').toUpperCase();
    if (!currency) continue;
    const key = `${month}|${deal.stage}|${currency}`;
    const row = rows.get(key) ?? { month, stageId: deal.stage, currency, count: 0, expectedCents: 0, kind: 'expected' as const };
    row.count += 1;
    row.expectedCents += amount;
    rows.set(key, row);
  }
  const unique = new Set(rows.values());
  const out: ForecastRow[] = [];
  for (const row of unique) {
    const target = input.conversion?.targetCurrency?.trim().toUpperCase();
    if (target) {
      const rate = statedRate(row.currency, target, input.conversion?.rates);
      if (rate === undefined) out.push({ ...row, missingRate: true });
      else out.push({ ...row, converted: { currency: target, rate, amountCents: convertMinorUnits(row.expectedCents, rate, row.currency, target) } });
    } else {
      out.push(row);
    }
  }
  return out.sort((a, b) => a.month.localeCompare(b.month) || a.stageId.localeCompare(b.stageId) || a.currency.localeCompare(b.currency));
}

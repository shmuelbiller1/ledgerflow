import { currencyDigits } from '../../lib/currencyMinorUnits';
import { getFiscalYearBounds } from '../../lib/fiscalCalendar';
import { staleTaxTablesOn } from '../../lib/tax/taxTableLastDays';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export interface AssistantFactsInput {
  today: string;
  timeZone?: string | null;
  currency?: string | null;
  fiscalYearStartMonth?: number | null;
  fiscalYearStartDay?: number | null;
}

export function todayIn(timeZone: string | null | undefined, now = new Date()): string {
  const format = (zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  try { return format(timeZone || 'UTC'); } catch { return format('UTC'); }
}

function minorUnits(currency: string | null): string {
  const digits = currencyDigits(currency ?? undefined);
  const example = digits === 0 ? '120000 is 120,000' : `120000 is ${(120000 / 10 ** digits).toLocaleString('en-US', { minimumFractionDigits: digits })}`;
  return `- Amounts in fields ending in "Cents" are stored in the currency's minor units (${currency ?? 'books currency'}: ${example}). A record with its own currency uses that currency's minor units. Show the person normal amounts in the record's currency, never minor units.`;
}

export function assistantFacts(input: AssistantFactsInput): string {
  const [y, m] = input.today.split('-').map(Number);
  const day = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${input.today}T12:00:00Z`));
  const lastMonth = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
  const fyStart = getFiscalYearBounds(input.today, input.fiscalYearStartMonth ?? 1, input.fiscalYearStartDay ?? 1).startDate;
  const startMonth = Number(fyStart.slice(5, 7)), startDay = Number(fyStart.slice(8, 10));
  const currency = input.currency && /^[A-Z]{3}$/.test(input.currency) ? input.currency : null;
  return [
    'Facts for this turn (from the application, not from the person):',
    `- Today is ${day} ${input.today}${input.timeZone ? ` (${input.timeZone})` : ''}. "This month" is ${MONTHS[m - 1]} ${y}; "last month" is ${MONTHS[lastMonth.m - 1]} ${lastMonth.y}.`,
    `- The financial year starts on ${MONTHS[startMonth - 1]} ${startDay}: "this year" means ${fyStart} to today unless the person says otherwise.`,
    currency ? `- The books are kept in ${currency}.` : '- The books\' currency is not set: say amounts without a currency symbol.',
    minorUnits(currency),
    '- A result\'s `figureScope` says what its figures cover. `books: "with-draft"` means they count drafted changes that are not in the books yet: say so, and never call them posted. `period` gives the dates (null: no limit).',
    ...staleTaxTablesOn(input.today).map(t => `- The ${t.family} tax table needs updating: its rows end ${t.lastDay}. Say so for a later date; never use its last row as current.`),
  ].join('\n');
}

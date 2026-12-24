import { parseAmountToCents } from '../utils';
import { formatCurrency } from '../../lib/moneyFormat';
import { unquoteSearchValue } from '../textNormalization';
import { AlgorithmDefinition } from './types';
import { addToDateISO, getLocalDateISO } from '../utils';
import { firstAmountText, restAfterCommandWord } from '../textShape';
import { currencyDigits } from '../currencyMinorUnits';
import { insightWords } from '../../locales/areas/insight-words';
import { insightShared } from '../../locales/areas/insight-shared';

export interface ParsedCommandIntent {
  type: 'transaction' | 'project' | 'query' | 'unknown';
  action?: 'expense' | 'revenue';
  amountCents?: number;
  description?: string;
  payee?: string;
  method?: string;
  dateStr?: string;
  projectName?: string;
  queryText?: string;
  displaySummary: string;
}

// Extract the project prefix first, then consume the separator once. The previous
// overlapping whitespace quantifiers could repeatedly backtrack on malformed input.
function projectNameFromCommand(text: string): string | null {
  const prefix = /^(?:new\s+)?(?:book\s+|realestate\s+|property\s+)?project/i.exec(text);
  if (!prefix) return null;
  const tail = text.slice(prefix[0].length);
  if (!tail || (tail[0] !== ':' && !/\s/.test(tail[0]))) return null;
  const afterWhitespace = tail.trimStart();
  let name = afterWhitespace.startsWith(':') ? afterWhitespace.slice(1).trimStart() : afterWhitespace;
  // With whitespace before a bare colon, the original expression treated ':' as the name.
  if (!name && tail.length !== afterWhitespace.length && afterWhitespace === ':') name = ':';
  return name && !/[\r\n\u2028\u2029]/.test(name) ? name.trim() : null;
}

/** OPEN-157: a typed number with only well-formed separators, as "digits[.digits]"; anything else (a date
 * "12.10.2026", "1,2,3") is returned unchanged so the caller reads only its leading number, as before.
 * "12,000" / "1,234.56" → thousands commas; "1.234.567" / "1.234,56" → thousands dots with a decimal
 * comma; "12,50" / "0,5" → a decimal comma (one or two digits). A single "1.234" stays a plain decimal. */
function normalizeGroupedAmount(token: string): string {
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(token)) return token.replace(/,/g, '');
  if (/^\d{1,3}(?:(?:\.\d{3}){2,}|(?:\.\d{3})+,\d{1,3})$/.test(token)) return token.replace(/\./g, '').replace(',', '.');
  if (/^\d+,\d{1,2}$/.test(token)) return token.replace(',', '.');
  return token;
}

/** Codes read in any letter case next to an amount ('80 sek'); none of them is an everyday English word. */
export const WELL_KNOWN_CURRENCY_CODES: ReadonlySet<string> = new Set(['USD', 'EUR', 'GBP', 'ILS', 'NIS', 'JPY', 'CAD', 'AUD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'BRL', 'MXN', 'INR', 'CNY', 'HKD', 'SGD', 'ZAR', 'KRW', 'KWD', 'AED', 'SAR']);
const KNOWN_CODE_ALT = [...WELL_KNOWN_CURRENCY_CODES].join('|').toLowerCase();
const MARKED_AMOUNT = new RegExp(`(?:[$€£₪¥₹]\\s*|\\b(?:${KNOWN_CODE_ALT})\\s*)(\\d)|(\\d)(?:[\\d,.]*\\d)?\\s*(?:${KNOWN_CODE_ALT})\\b`);

/** Where the amount a currency marks starts ('2 cups for $8' → the 8), when one does; on lower-cased text. */
function markedAmountAt(lower: string): number | undefined {
  const m = MARKED_AMOUNT.exec(lower);
  if (!m) return undefined;
  return m[1] !== undefined ? m.index + m[0].length - 1 : m.index;
}

/** The prefixes document numbers are written with. */
const DOC_PREFIXES = 'inv|bill|po|so|est|qt|cn|vc|dn|pmt|pay|je|rec|rcpt|ref|rma|fa|tx|wo|ord';

/** Numbers that name something (a document reference, a date, a phone number), one word at a time: never an amount. */
const IDENTIFIER_WORDS: readonly RegExp[] = [
  /^#\d+$/, // #2231
  // "gas-400", "rent1200" and "coffee_450" are money: a word names a record only when it has one of these shapes
  new RegExp(`^(?:${DOC_PREFIXES})[-_#/]?\\d{3,}$`), // inv2026, po-7781
  new RegExp(`^(?:${DOC_PREFIXES})[-_#/](?=[\\w#/-]*\\d{3})[\\w#/-]*\\d$`), // inv-a-0042
  /^[a-z]+(?:[-_#/]\d+){2,}$/, // acme-2026-0349
  /^[a-z]+[-_#/]?0\d{2,}$/, // abc-0042: an amount is not written with a leading zero
  /^\d+(?:-\d+){2,}$/, // 2026-12-22 ("10-15 lunch" is not one)
  /^(?:\d{4}-\d{2,}|\d{2,}-\d{5,})$/, // 2026-0349, 050-1234567
  /^\d{1,2}[/.]\d{1,2}[/.](?:19|20)\d\d$/, // 12.10.2026
  /^(?:19|20)\d\d[/.]\d{1,2}[/.]\d{1,2}$/,
  /^\d{1,2}\/\d{1,2}\/\d\d$/,
  /^\+\d[\d().-]{6,}$/, // +15550210
];
/** "usd500", "nis-40": a currency beside a number is money, whatever it looks like. */
const CURRENCY_FIRST = new RegExp(`^(?:${KNOWN_CODE_ALT})[-_#/]?\\d`);
/** "invoice 1042", "PO #7781": someone looking a record up, not entering one. Single spaces (see below). */
const LOOKUP = /^(?:invoice|bill|po|purchase order|estimate|quote|payment|receipt|journal|credit note|vendor credit|order)(?: ?(?:no\.?|number|#))? ?\d{3,}$/;

const blank = (found: string) => ' '.repeat(found.length);
/** The text with every identifier turned to spaces of the same length, so positions still line up. */
function withoutIdentifiers(lower: string): string {
  if (LOOKUP.test(lower.replace(/\s+/g, ' '))) return blank(lower);
  return lower
    .replace(/\+\d{1,3}(?: \d{2,4}){2,4}|# \d+/g, blank) // +1 555 0210, # 2231
    .replace(/[^\s,;:()]+/g, word => {
      const core = word.endsWith('.') ? word.slice(0, -1) : word;
      return !CURRENCY_FIRST.test(core) && IDENTIFIER_WORDS.some(pattern => pattern.test(core)) ? blank(word) : word;
    });
}

// Deterministic PEG-lite parsing for natural language entries and commands. MU-01: the amount is in `currency`'s
// minor units when given ("spent 5000" in yen books is ¥5,000, not 500,000 yen); cents when not.
export function parseNaturalLanguageEntry(text: string, currency?: string): ParsedCommandIntent {
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();
  
  if (!trimmed) {
    return { type: 'unknown', displaySummary: '' };
  }

  // 1. Check for Project Creation intent: "new project: Shakespeare Folio", "new book project Aspen"
  const projectName = projectNameFromCommand(trimmed);
  if (projectName !== null) {
    return {
      type: 'project',
      projectName,
      displaySummary: insightShared.t('nlParser.createProject', { projectName })
    };
  }

  // 2. Check for Query/Report intent: "show maui repairs", "report q3 revenue"
  const queryText = restAfterCommandWord(trimmed, ['show', 'find', 'query', 'report']);
  if (queryText && !/\$\d+|\bpaid\b|\bearned\b/.test(lower)) {
    return {
      type: 'query',
      queryText: queryText.trim(),
      displaySummary: insightShared.t('nlParser.queryLedger', { queryText: queryText.trim() })
    };
  }

  // 3. Check for Transaction intent: if contains currency symbol or numbers with financial verbs/keywords.
  // Identifiers are blanked (the same length, so positions still line up) before anything reads an amount.
  const amounts = withoutIdentifiers(lower);
  const hasAmount = /\$|\b\d+(?:\.\d{1,2})?\b/.test(amounts);
  const hasFinancialKeywords = /(paid|spent|bought|earned|got|received|sold|cash|chase|card|check|gas|rent|lunch|coffee|cab|uber|hotel|groceries|salary|client|fee|invoice)/.test(amounts);
  // a number on its own ("2026", "1050") is a search: an entry needs a word or a currency beside it
  const bareNumber = /^[\d\s.,]+$/.test(amounts.trim());

  if ((hasAmount || hasFinancialKeywords) && !bareNumber) {
    let action: 'expense' | 'revenue' = 'expense';
    let amountCents = 0;
    let method = 'Cash';
    let dateStr = getLocalDateISO();
    let payee = '';

    // Action detection
    if (/(earned|received|got|sold|deposit|revenue|income)/.test(lower)) {
      action = 'revenue';
    }

    // Amount extraction
    let amountToken = '';
    // the amount a currency marks wins over an earlier count ('Bought 2 cup of coffee for $8' is $8, not $2)
    const markedAt = markedAmountAt(amounts);
    const amtMatch = firstAmountText(markedAt === undefined ? amounts : amounts.slice(markedAt));
    if (amtMatch !== undefined) {
      // OPEN-157: the whole first number, thousands separators included ("$12,000" is 12,000, not 12.00;
      // "1,234,567" is not 1); normalizeGroupedAmount accepts only well-formed grouping and a decimal comma,
      // and anything else keeps its leading number, so the parse never throws while typing.
      // review on #1070: a three-decimal currency keeps all of its own decimals (KWD "1.234" is 1234 fils,
      // not 1230). The first amount starts at the text's first digit.
      const places = Math.max(2, currencyDigits(currency));
      amountToken = /^\d(?:[\d,.]*\d)?/.exec(amounts.slice(markedAt ?? amounts.indexOf(amtMatch)))?.[0] ?? amtMatch;
      const plain = /^(\d+)(?:\.(\d+))?/.exec(normalizeGroupedAmount(amountToken)) ?? /^(\d+)/.exec(amtMatch);
      const full = plain ? plain[1] + (plain[2] ? '.' + plain[2].slice(0, places) : '') : amtMatch;
      amountCents = parseAmountToCents(full, { currency });
    }

    // Payment method
    if (/(cash)/.test(lower)) method = 'Cash';
    else if (/(chase|card|credit|visa|mastercard|amex)/.test(lower)) method = 'Credit Card';
    else if (/(check|cheque|bank|wire|transfer)/.test(lower)) method = 'Checking Account';

    // Date
    if (/(yesterday)/.test(lower)) {
      dateStr = addToDateISO(getLocalDateISO(), { days: -1 });
    }

    // Payee extraction e.g. "paid Maria 150", "paid $100 to Starbucks"
    const payeeMatch = trimmed.match(/(?:paid|to|from|vendor)\s+("[^"]+"|'[^']+'|[A-Z][a-z0-9]+(?:\s+[A-Z][a-z0-9]+)?|[\p{Script=Hebrew}\p{M}]+(?:\s+[\p{L}\p{M}]+)?)/u);
    if (payeeMatch && payeeMatch[1]) {
      payee = unquoteSearchValue(payeeMatch[1]).trim();
    }

    // Description extraction
    const stopWords = ['paid', 'spent', 'bought', 'earned', 'received', 'got', 'sold', 'cash', 'card', 'chase', 'credit', 'check', 'yesterday', 'today', 'for', 'on', 'to', 'from', payee.toLowerCase()].filter(Boolean);
    const words = trimmed.split(/\s+/).filter(w => !stopWords.includes(w.toLowerCase()) && !w.startsWith('$') && !/^\d+(?:\.\d+)?$/.test(w) && (amountToken === '' || w.replace(/[,.;:]$/, '') !== amountToken));
    const description = words.join(' ') || (action === 'revenue' ? 'Income Event' : 'Expense Event');

    const formattedAmount = formatCurrency(amountCents, currency);
    const summary = action === 'revenue' ? insightShared.t('nlParser.recordRevenueVia', { formattedAmount, description, value: payee ? ` (${payee})` : '', method }) : insightShared.t('nlParser.recordExpenseVia', { formattedAmount, description, value: payee ? ` (${payee})` : '', method });

    return {
      type: 'transaction',
      action,
      amountCents,
      description,
      payee,
      method,
      dateStr,
      displaySummary: summary
    };
  }

  return { type: 'unknown', displaySummary: '' };
}

export const NL_PARSER_ALGO: AlgorithmDefinition = {
  id: 'nl_parser',
  domain: 'system',
  get name() { return insightWords.t('nlParser.deterministicNlEntryGrammar'); },
  get description() { return insightShared.t('nlParser.parsesNaturalSentencesLikePaid'); },
  inputs: [],
  compute: (ctx, _inputs) => {
    const start = performance.now();
    const sample = "paid $40 gas cash yesterday";
    const result = parseNaturalLanguageEntry(sample);
    const ms = performance.now() - start;

    return {
      metrics: [
        { label: insightWords.t('nlParser.sampleInput'), value: `"${sample}"` },
        { label: insightWords.t('nlParser.parsedIntent'), value: result.type },
        { label: insightWords.t('nlParser.amountParsed'), value: `${formatCurrency(result.amountCents || 0, ctx.reportingCurrency)}` },
        { label: 'Category/Desc', value: result.description || 'Unknown' },
        { label: insightWords.t('autoSetup.executionTime'), value: `${ms.toFixed(2)} ms` }
      ],
      charts: [],
      insights: [
        insightWords.t('nlParser.parsedSuccessfullyUsingDeterministicGrammar', { ms: ms.toFixed(2) }),
        `Summary: ${result.displaySummary}`,
        insightWords.t('nlParser.pegLiteGrammarExecutesInstantly')
      ]
    };
  }
};


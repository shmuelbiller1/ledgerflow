import { ownFieldText } from './customFields';
import { entryOriginFilterOf } from './entryOrigin';
import { normalizeSearchText, unquoteSearchValue } from './textNormalization';
import { FilterCriteria, ChartAccount, Transaction, TransactionLine, DimensionNode } from '../types';
import { entryLabel, picksAccounts } from '../areas/reports/domain/entryLabels';
import { viewPicks } from '../areas/reports/domain/savedViewEntries';
import { createLabelSearch, entryMeetsLabels, labelTextMatches, readLabelAsks, resolveSavedLabels, searchLabelsOf, type SearchLabels } from './labelSearch';
import type { SavedView } from '../stores/useSavedViewsStore';
import { LedgerEngine } from '../kernel/ledger/LedgerEngine';
import { jaroWinklerSimilarity } from '../lib/algorithms';
import { TruthEngine } from '../modules/integrity/TruthEngine';
import { currencyDigits } from './currencyMinorUnits';
import { format } from 'date-fns';
import { parseLocalDate, resolveAccountName } from '../lib/utils';
import { baseAbsoluteTotal, isSimulationTransaction, isTransactionInDateRange } from './txFilters';
import { searchTransactions } from './serverSearch';

// RULES PATTERN ENGINE: Pre-compiled static regex for maximum pipeline throughput
export const PATTERNS = {
  OP: /(>=|<=|[><=])\s*([\d,]+(?:\.\d+)?)/,
  TEXT_OP: /(greater than|more than|over|above|less than|under|below|at least|at most|around|about|approx|approximately)\s*([\d,]+(?:\.\d+)?)/,
  RANGE: /between\s*([\d,]+(?:\.\d+)?)\s*and\s*([\d,]+(?:\.\d+)?)/,
  PERCENTILE: /\b(top|bottom)\s*(10|25|50)\s*%?\b/,
  MONTH: /\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/,
  YEAR: /\b(20\d{2})\b/,
  RELATIVE: /\b(last month|this month|last week|this week|yesterday|today|last year|this year|last 7 days|last 30 days|ytd)\b/,
  QUARTER: /\b(q[1-4])\b/,
  DATE_RANGE: /(\d{4}-\d{2}-\d{2})\s*(?:to|and)\s*(\d{4}-\d{2}-\d{2})/,
  SINCE_DATE: /\b(since|after)\s*(\d{4}-\d{2}-\d{2})\b/,
  BEFORE_DATE: /\b(before|until)\s*(\d{4}-\d{2}-\d{2})\b/,
  CATEGORY: /(category|type|account):\s*([\p{L}\p{M}\p{N}\s]+)/u,
  PROJECT: /(project|initiative|tag):\s*([\p{L}\p{M}\p{N}\s]+)/u,
  CLASS: /(class|segment):\s*([\p{L}\p{M}\p{N}\s]+)/u,
  LOCATION: /(location|office|site):\s*([\p{L}\p{M}\p{N}\s]+)/u,
  STARTS_WITH: /starts\s+with\s+("[^"]*"|'[^']*'|[\p{L}\p{M}\p{N}\s]+)/u,
  ENDS_WITH: /ends\s+with\s+("[^"]*"|'[^']*'|[\p{L}\p{M}\p{N}\s]+)/u,
  CONTAINS: /contains\s+("[^"]*"|'[^']*'|[\p{L}\p{M}\p{N}\s]+)/u,
  ERROR: /\b(error|mismatch|conflict|audit|review|unbalanced)\b/,
  AVERAGE: /\b(above|below)\s+average\b/,
};

type NormalizedTransaction = Pick<Transaction, 'id' | 'date' | 'description' | 'totalAmountCents'> & Partial<Omit<Transaction, 'lines'>> & {
  lines?: (TransactionLine & { memo?: string })[];
  notes?: string;
  _normalized?: { absAmount: number; sanitizedDescription: string; searchStr?: string };
};
type QuerySavedView = Pick<SavedView, 'filter'> & Partial<Omit<SavedView, 'filter'>> & { filter: SavedView['filter'] & { includeSimulations?: boolean } };

/** The chosen accounts and label values, each as a test on an entry's lines. */
function pickedBy(criteria: FilterCriteria | null, accounts: ChartAccount[], nodes: DimensionNode[]): Array<(tx: Transaction) => boolean> {
  if (!criteria) return [];
  const one = (value?: string) => (value && value !== 'All' ? [value] : []);
  const onAccounts = [criteria.selectedCategories, one(criteria.category), one(criteria.account)].filter(chosen => chosen?.length).map(chosen => picksAccounts(chosen!, accounts));
  const labels = ([['project', criteria.selectedProjects], ['project', one(criteria.project)], ['class', criteria.selectedClasses], ['location', criteria.selectedLocations]] as const)
    .flatMap(([label, chosen]) => (chosen?.length ? [entryLabel(label, nodes || []).picks(chosen)] : []));
  return [...onAccounts, ...labels];
}

/** FilterCriteria amount bounds use the ledger's normalized base-minor-units / 100 scale. */
export function amountFilterValueFromMinorUnits(minorUnits: number): number {
  return minorUnits / 100;
}

/** Convert the normalized filter scale back to minor units for a currency-aware input field. */
export function amountFilterValueToMinorUnits(filterValue: number): number {
  return Number.isFinite(filterValue) ? Math.round(filterValue * 100) : 0; // currency-fixed: filter values are defined as minor units / 100
}

export interface QueryEngineOptions<T extends NormalizedTransaction = NormalizedTransaction> {
  normalized: T[];
  filterCriteria: FilterCriteria | null;
  searchTerm: string;
  accounts: ChartAccount[];
  activeView: QuerySavedView | undefined | null;
  dimensionNodes: DimensionNode[];
  /** the workspace's labels, so `property:house-1` is understood; the usual ones when not given */
  dimensions?: SearchLabels;
  thresholds: {
    avg: number;
    totalVolume: number;
    percentiles: {
      top10: number;
      top25: number;
      bottom10: number;
    };
  };
  userUid?: string;
  /** MU-01: the books' currency, so a typed "> 5000" is ¥5,000 or 5,000 dinars, not 5,000 × 100 minor units */
  currency?: string;
  /** the customer and the supplier an entry is with, by the ids it carries */
  parties?: { customer: (tx: Transaction) => string; vendor: (tx: Transaction) => string };
}

/** What "above average" and "top 10%" mean among these entries. */
export function searchThresholds(normalized: ReadonlyArray<{ _normalized: { absAmount: number } }>): QueryEngineOptions['thresholds'] {
  if (normalized.length === 0) return { avg: 0, totalVolume: 0, percentiles: { top10: 0, top25: 0, bottom10: 0 } };
  const totalVolume = normalized.reduce((acc, t) => acc + t._normalized.absAmount, 0);
  const amounts = normalized.map(t => t._normalized.absAmount).sort((a, b) => b - a), at = (share: number) => amounts[Math.floor(amounts.length * share)] || 0;
  return { avg: totalVolume / normalized.length, totalVolume, percentiles: { top10: at(0.1), top25: at(0.25), bottom10: at(0.9) } };
}

export class TransactionQueryEngine {
  static query<T extends NormalizedTransaction>(options: QueryEngineOptions<T>): T[] {
    const {
      normalized,
      filterCriteria,
      searchTerm,
      accounts,
      activeView,
      dimensionNodes,
      dimensions,
      thresholds,
      userUid,
      currency,
      parties
    } = options;
    const nameOn = (side: 'customer' | 'vendor', t: NormalizedTransaction) => normalizeSearchText(parties?.[side](t as Transaction) || '');
    const isWith = (t: NormalizedTransaction, typed: string) => nameOn('customer', t).includes(typed) || nameOn('vendor', t).includes(typed);
    // customer: and vendor: ask for one side; an entry that names neither by id is known by its payee
    const partyMeets = (t: NormalizedTransaction, side: 'payee' | 'customer' | 'vendor', typed: string) => {
      if (side === 'payee') return normalizeSearchText(t.payee || '').includes(typed) || isWith(t, typed);
      const name = nameOn(side, t) || (nameOn(side === 'customer' ? 'vendor' : 'customer', t) ? '' : normalizeSearchText(t.payee || ''));
      return name.includes(typed);
    };
    const hasCurrency = typeof currency === 'string' && currency.trim().length > 0;
    // MU-01: absAmount is the entry's size in base minor units over 100, so a typed amount is read in the
    // books' minor units and put on the same scale (for yen books "5000" is 5000 / 100; for dinars 5,000,000 / 100)
    const typedAmount = (text: string) => amountFilterValueFromMinorUnits(TruthEngine.parseAmountToCents(text, currency));
    const typedNumber = (text: string) => Number.parseFloat(text) * 10 ** currencyDigits(currency) / 100;
    // review on #1070: a bound with more decimals than the currency is never rounded to the nearest unit (that
    // could let in or drop an entry on the wrong side); it moves to the whole minor unit inside the bound:
    // ">= ¥5000.4" is ">= ¥5001", "<= ¥5000.4" is "<= ¥5000". A bound the currency can hold is read as before.
    const typedBound = (text: string, direction: 'up' | 'down') => {
      const digits = currencyDigits(currency);
      const m = /^(\d+)(?:\.(\d*))?$/.exec(text.replace(/,/g, ''));
      const rawFraction = m?.[2] || '';
      let end = rawFraction.length;
      while (end > 0 && rawFraction[end - 1] === '0') end--;
      const fraction = rawFraction.slice(0, end);
      if (!m || fraction.length <= digits) return typedAmount(text);
      const kept = Number(m[1]) * 10 ** digits + Number(fraction.slice(0, digits) || 0);
      return amountFilterValueFromMinorUnits(direction === 'up' ? kept + 1 : kept);
    };
    // the side a bound is pulled to: ">" and "<=" keep the whole units below it, ">=" and "<" the ones above
    const boundFor = (op: string, text: string) => {
      if (op === '>' || op === '<=') return typedBound(text, 'down');
      if (op === '>=' || op === '<') return typedBound(text, 'up');
      return typedAmount(text);
    };

    const hasFilter = filterCriteria && Object.keys(filterCriteria).length > 0;
    
    // The search box, or a search set from elsewhere (the command palette's "show …")
    const effectiveSearchTerm = (searchTerm.trim() || filterCriteria?.searchTerm?.trim() || '');
    const hasSearch = effectiveSearchTerm.length > 0;
    
    const allowSimulations = Boolean(filterCriteria?.includeSimulations || activeView?.filter?.includeSimulations);
    if (!hasFilter && !hasSearch && !activeView) {
      return allowSimulations ? normalized : normalized.filter(t => !isSimulationTransaction(t as Transaction));
    }

    // #1319 LAB-1..3, 7: labels are read by the one label search (labelSearch.ts), levels beneath and split shares included
    const searchLabels = searchLabelsOf(dimensions);
    const { asks: labelAsks, rest: withoutLabels } = readLabelAsks(normalizeSearchText(effectiveSearchTerm), searchLabels);
    // a number is typed on purpose: "house-2" is never a misspelt "house-1"
    const digits = (text: string) => text.replace(/\D/g, '');
    const sameNumbers = (typed: string, name: string) => !/\d/.test(typed) || digits(typed) === digits(name);
    const looksLike = (typed: string, name: string, least = 0.88) => sameNumbers(typed, name) && jaroWinklerSimilarity(typed, name) > least;
    const labelSearch = createLabelSearch(dimensionNodes, looksLike);
    const savedLabels = resolveSavedLabels(activeView?.filter?.labels, { dimensions: searchLabels, nodes: dimensionNodes });
    if (savedLabels.problem) return []; // a label the view was made for is gone: nothing, never everything

    const viewSearch = readLabelAsks(normalizeSearchText(activeView?.filter?.searchTerm || ''), searchLabels);

    const lowerSearch = withoutLabels.trim();
    /** the accounts a word names by what they are called today, their code or their category */
    const accountsByWord = new Map<string, Set<string>>();
    const accountsNamed = (word: string) => {
      const known = accountsByWord.get(word);
      if (known) return known;
      const ids = new Set(accounts.filter(a => [a.name, a.code, a.category].some(text => normalizeSearchText(text || '').includes(word))).map(a => a.id));
      accountsByWord.set(word, ids);
      return ids;
    };
    const isOnAccount = (t: NormalizedTransaction, word: string) => Boolean(t.lines?.some(l => accountsNamed(word).has(l.accountId)));
    /** entries that hold the typed text as it stands; the words below add to them, never take them away */
    let holdText = new Set<string>();
    // Only a number with decimals (45.50, 45,50) is an exact amount query, the same as "= 45.50".
    // A whole number (1042, 2026) keeps the old text and year search; a comma with three digits (1,042)
    // is a grouped whole number too, so it stays with the old way.
    const bareAmountText = /^\d[\d,]*[.,]\d{1,3}$/.test(lowerSearch) && !/,\d{3}$/.test(lowerSearch) ? lowerSearch : '';
    // Fast path N-gram token search for single word queries
    if (!bareAmountText && lowerSearch && !labelAsks.length && !lowerSearch.includes(':') && !Object.values(PATTERNS).some(pattern => pattern.test(lowerSearch)) && !/(?:^|\s)(?:-|not\s)/i.test(lowerSearch)) {
      const fastMatches = searchTransactions(normalized as Transaction[], lowerSearch);
      holdText = new Set(fastMatches.map(t => t.id));
      // found by its text alone only when no label, party or account answers its words, or those entries would be left out;
      // and never inside a saved view, which has its own filters
      if (fastMatches.length > 0 && !hasFilter && !activeView && !normalized.some(t => !holdText.has(t.id) && lowerSearch.split(/\s+/).some(word => labelSearch.finds(t, word) || isWith(t, word) || isOnAccount(t, word)))) {
        return (allowSimulations ? fastMatches : fastMatches.filter(t => !isSimulationTransaction(t))) as T[];
      }
    }
    
    // Parse Key-Value directives, amount operators, temporal context, and free-text terms
    const keyValues: Record<string, string> = {};
    let queryText = lowerSearch;
    
    // Extract key:value filters (e.g., category:Meals, account:Checking, type:expense, status:pending, payee:Apple, is:pending, min:100, max:500)
    const kvRegex = /\b(category|account|type|status|payee|vendor|customer|tag|code|id|min|max|is):\s*("[^"]*"|'[^']*'|[\p{L}\p{M}\p{N}_./-]+)/giu;
    let kvMatch;
    while ((kvMatch = kvRegex.exec(lowerSearch)) !== null) {
      const key = normalizeSearchText(kvMatch[1]);
      const val = normalizeSearchText(unquoteSearchValue(kvMatch[2]));
      keyValues[key] = val;
    }
    queryText = queryText.replace(kvRegex, ' ');

    // 1. Precise Amount Operators
    const opMatch = queryText.match(PATTERNS.OP);
    if (opMatch) queryText = queryText.replace(PATTERNS.OP, ' ');

    const textOpMatch = queryText.match(PATTERNS.TEXT_OP);
    if (textOpMatch) queryText = queryText.replace(PATTERNS.TEXT_OP, ' ');

    const rangeMatch = queryText.match(PATTERNS.RANGE);
    if (rangeMatch) queryText = queryText.replace(PATTERNS.RANGE, ' ');

    // A bare decimal amount is an amount only: clear the text so the year/date parsers and word matching do not use it.
    if (bareAmountText) queryText = ' ';

    // Money filters have no meaning until the caller supplies the books' currency. Do not silently
    // interpret typed bounds or saved-view bounds as USD while the workspace is still loading.
    const hasSavedAmountBounds = activeView?.filter?.minAmountCents !== undefined || activeView?.filter?.maxAmountCents !== undefined;
    if (!hasCurrency && (bareAmountText || opMatch || textOpMatch || rangeMatch || keyValues.min || keyValues.max || hasSavedAmountBounds)) return [];

    const percentileMatch = queryText.match(PATTERNS.PERCENTILE);
    if (percentileMatch) queryText = queryText.replace(PATTERNS.PERCENTILE, ' ');

    const averageMatch = queryText.match(PATTERNS.AVERAGE);
    if (averageMatch) queryText = queryText.replace(PATTERNS.AVERAGE, ' ');

    // 2. Temporal Context Parsers (Most specific first)
    const dateRangeMatch = queryText.match(PATTERNS.DATE_RANGE);
    if (dateRangeMatch) queryText = queryText.replace(PATTERNS.DATE_RANGE, ' ');

    const sinceDateMatch = queryText.match(PATTERNS.SINCE_DATE);
    if (sinceDateMatch) queryText = queryText.replace(PATTERNS.SINCE_DATE, ' ');

    const beforeDateMatch = queryText.match(PATTERNS.BEFORE_DATE);
    if (beforeDateMatch) queryText = queryText.replace(PATTERNS.BEFORE_DATE, ' ');

    const relativeTimeMatch = queryText.match(PATTERNS.RELATIVE);
    if (relativeTimeMatch) queryText = queryText.replace(PATTERNS.RELATIVE, ' ');

    const quarterMatch = queryText.match(PATTERNS.QUARTER);
    if (quarterMatch) queryText = queryText.replace(PATTERNS.QUARTER, ' ');

    const monthMatch = queryText.match(PATTERNS.MONTH);
    if (monthMatch) queryText = queryText.replace(PATTERNS.MONTH, ' ');

    const yearMatch = queryText.match(PATTERNS.YEAR);
    if (yearMatch) queryText = queryText.replace(PATTERNS.YEAR, ' ');

    // 3. Entity & Advanced String Tags
    const categoryMatch = queryText.match(PATTERNS.CATEGORY);
    if (categoryMatch) queryText = queryText.replace(PATTERNS.CATEGORY, ' ');

    const projectMatch = queryText.match(PATTERNS.PROJECT);
    if (projectMatch) queryText = queryText.replace(PATTERNS.PROJECT, ' ');

    const classMatch = queryText.match(PATTERNS.CLASS);
    if (classMatch) queryText = queryText.replace(PATTERNS.CLASS, ' ');

    const locationMatch = queryText.match(PATTERNS.LOCATION);
    if (locationMatch) queryText = queryText.replace(PATTERNS.LOCATION, ' ');

    const startsWithMatch = queryText.match(PATTERNS.STARTS_WITH);
    if (startsWithMatch) queryText = queryText.replace(PATTERNS.STARTS_WITH, ' ');

    const endsWithMatch = queryText.match(PATTERNS.ENDS_WITH);
    if (endsWithMatch) queryText = queryText.replace(PATTERNS.ENDS_WITH, ' ');

    const containsMatch = queryText.match(PATTERNS.CONTAINS);
    if (containsMatch) queryText = queryText.replace(PATTERNS.CONTAINS, ' ');

    const errorMatch = queryText.match(PATTERNS.ERROR);
    if (errorMatch) queryText = queryText.replace(PATTERNS.ERROR, ' ');

    // 4. Negative Terms (-term or NOT term)
    const negativeTerms: string[] = [];
    const negRegex = /(?:^|\s)-(?:"[^"]*"|'[^']*'|[\p{L}\p{M}\p{N}_.-]+)|(?:^|\s)NOT\s+("[^"]*"|'[^']*'|[\p{L}\p{M}\p{N}_.-]+)/giu;
    let negMatch;
    while ((negMatch = negRegex.exec(queryText)) !== null) {
      const rawMatch = negMatch[0].trim();
      if (rawMatch.startsWith('-')) {
        negativeTerms.push(normalizeSearchText(unquoteSearchValue(rawMatch.substring(1))));
      } else if (negMatch[1]) {
        negativeTerms.push(normalizeSearchText(unquoteSearchValue(negMatch[1])));
      }
    }
    queryText = queryText.replace(negRegex, ' ');

    // 5. Remaining Free-Text Words
    const freeTextKeywords = normalizeSearchText(queryText)
      .split(/\s+/)
      .map((w: string) => w.trim())
      .filter((w: string) => w.length > 0 && w !== 'and' && w !== 'or');

    const wordGroups: string[][] = [];
    let either = false;
    for (const word of normalizeSearchText(queryText).split(/\s+/).filter(Boolean)) {
      if (word === 'or') { either = wordGroups.length > 0; continue; }
      if (word === 'and') continue;
      if (either) wordGroups[wordGroups.length - 1].push(word); else wordGroups.push([word]);
      either = false;
    }

    // 6. Accounts each word names, a misspelt one too (only when the search has no other form)
    const possibleEntityMatch = freeTextKeywords.length > 0 && !labelAsks.length && !Object.values(PATTERNS).some(p => lowerSearch.match(p));
    const misspeltAccounts = new Map<string, Set<string>>(possibleEntityMatch ? freeTextKeywords.map(kw => [kw, new Set(accounts.filter(a =>
      normalizeSearchText((a.name || '')).includes(kw) || normalizeSearchText((a.category || '')).includes(kw) || looksLike(kw, normalizeSearchText((a.name || '')))
      || (kw.length >= 5 && normalizeSearchText((a.name || '')).split(/\s+/).some(word => looksLike(kw, word)))
    ).map(a => a.id))]) : []);
    const accountMap = new Set(accounts.map(a => a.id));
    const accountsById = new Map(accounts.map(a => [a.id, a]));
    const picked = pickedBy(filterCriteria, accounts, dimensionNodes);

    // Helper function to test keyword presence across all searchable transaction fields
    const checkKeywordMatch = (t: NormalizedTransaction, kw: string): boolean => {
      if (!kw) return true;
      if (normalizeSearchText((t.description || '')).includes(kw)) return true;
      if (normalizeSearchText(t._normalized?.sanitizedDescription).includes(kw)) return true;
      if (normalizeSearchText((t.payee || '')).includes(kw) || isWith(t, kw)) return true;
      if (normalizeSearchText(t.reference || '').includes(kw) || normalizeSearchText(t.notes || '').includes(kw)) return true;
      if (t.project && labelTextMatches(t.project, kw)) return true;
      if (normalizeSearchText((t.id || '')).includes(kw)) return true;
      if (normalizeSearchText((t.type || '')).includes(kw)) return true;
      if (normalizeSearchText((t.status || '')).includes(kw)) return true;
      if (t.tags && t.tags.some((tag: string) => labelTextMatches(tag, kw))) return true;
      if (t.metadata && normalizeSearchText(ownFieldText(t)).includes(kw)) return true;

      if (t.lines) {
        for (const l of t.lines) {
          if (normalizeSearchText((l.description || '')).includes(kw)) return true;
          if (normalizeSearchText((l.accountName || '')).includes(kw)) return true;
          if (normalizeSearchText((l.memo || '')).includes(kw)) return true;
          if (l.tags && l.tags.some((tg: string) => labelTextMatches(tg, kw))) return true;
        }
      }

      // any line of the entry, by what its account is called today
      if (isOnAccount(t, kw) || t.lines?.some(l => misspeltAccounts.get(kw)?.has(l.accountId)) || labelSearch.finds(t, kw)) return true;

      if (kw.length >= 3 && sameNumbers(kw, t.description || '')) {
        const similarity = jaroWinklerSimilarity(kw, normalizeSearchText((t.description || '')), userUid, t._normalized?.sanitizedDescription);
        if (similarity >= 0.85) return true;
      }

      return false;
    };

    // Intent Resolution & Sub-Hot-Loop Pre-computation (CRITICAL FOR PERFORMANCE AT 100k RECORDS)
    const opVal = bareAmountText
      ? { op: '=', val: typedAmount(bareAmountText) }
      : opMatch ? { op: opMatch[1], val: boundFor(opMatch[1], opMatch[2]) } : null;
    let textOp = null;
    if (textOpMatch) {
      const phrase = textOpMatch[1];
      const text = textOpMatch[2];
      if (phrase.includes('greater') || phrase.includes('more') || phrase.includes('over') || phrase.includes('above')) textOp = { op: '>', val: boundFor('>', text) };
      else if (phrase.includes('less') || phrase.includes('under') || phrase.includes('below')) textOp = { op: '<', val: boundFor('<', text) };
      else if (phrase.includes('least')) textOp = { op: '>=', val: boundFor('>=', text) };
      else if (phrase.includes('most')) textOp = { op: '<=', val: boundFor('<=', text) };
      else if (phrase.includes('around') || phrase.includes('about') || phrase.includes('approx')) textOp = { op: '~', val: typedAmount(text) };
    }

    // Precalculate parsed parameters for Range Logic (the ends pulled inside the range, as above)
    const rangeMin = rangeMatch ? typedBound(rangeMatch[1], 'up') : 0;
    const rangeMax = rangeMatch ? typedBound(rangeMatch[2], 'down') : 0;

    // Precalculate Month Logic
    const parsedMonthIdx = (() => {
      if (!monthMatch) return -1;
      const mNames = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december", "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
      return mNames.indexOf(normalizeSearchText(monthMatch[1])) % 12;
    })();
    const parsedMonthStr = parsedMonthIdx !== -1 ? (parsedMonthIdx + 1).toString().padStart(2, '0') : '';

    // Precalculate Relative Date thresholds and state variables
    const parsedRelativeRel = relativeTimeMatch ? normalizeSearchText(relativeTimeMatch[1]) : '';
    const parsedNow = new Date();
    const parsedNowMonth = parsedNow.getMonth();
    const parsedNowYear = parsedNow.getFullYear();
    const parsedNowTime = parsedNow.getTime();
    const parsedTodayStr = format(parsedNow, 'yyyy-MM-dd');

    // Precalculate prefix filter parameters
    const queryStartsWith = startsWithMatch ? normalizeSearchText(unquoteSearchValue(startsWithMatch[1]).trim()) : '';
    const queryEndsWith = endsWithMatch ? normalizeSearchText(unquoteSearchValue(endsWithMatch[1]).trim()) : '';
    const queryContains = containsMatch ? normalizeSearchText(unquoteSearchValue(containsMatch[1]).trim()) : '';

    const inView = viewPicks(activeView?.filter || {}, accounts, dimensionNodes || []);

    return normalized.filter(t => {
      // Identity Consistency Guard
      if (!t.id || !t._normalized) return false;

      // #100: Ghost / simulation / forecast isolation from normal queries unless explicitly requested
      const allowSimulations = Boolean(filterCriteria?.includeSimulations || activeView?.filter?.includeSimulations);
      if (!allowSimulations && isSimulationTransaction(t as Transaction)) {
        return false;
      }

      // Active View (Saved Search & Filters)
      if (activeView) {
        const vFilter = activeView.filter;
        
        if (!inView(t as Transaction)) return false;

        // review on #1070: a view's bounds are in the books' currency, so they meet the entry's size in the books'
        // currency (the stored total can be in either currency)
        if (vFilter.minAmountCents !== undefined || vFilter.maxAmountCents !== undefined) {
          const size = baseAbsoluteTotal(t as Transaction, currency);
          if (vFilter.minAmountCents !== undefined && size < vFilter.minAmountCents) return false;
          if (vFilter.maxAmountCents !== undefined && size > vFilter.maxAmountCents) return false;
        }
        if (savedLabels.expr && !entryMeetsLabels(t, savedLabels.expr)) return false;

        // View-based OR search matching any word in view's searchTerm
        if (vFilter.searchTerm) {
          if (viewSearch.asks.length && !labelSearch.meets(t, viewSearch.asks)) return false;
          const viewWords = viewSearch.rest.split(/\s+/).filter(Boolean);
          if (viewWords.length > 0) {
            const matchesAnyViewWord = viewWords.some((w: string) => checkKeywordMatch(t, w));
            if (!matchesAnyViewWord) return false;
          }
        }
      }

      // Filter Criteria (UI Overrides) - Optimized Procedural Filtering
      if (filterCriteria) {
        if (!picked.every(meets => meets(t as Transaction))) return false;
        if ((filterCriteria.selectedStatuses?.length ?? 0) > 0) {
          if (!filterCriteria.selectedStatuses?.includes(t.status || '')) return false;
        }
        if (filterCriteria.enteredVia && entryOriginFilterOf(t) !== filterCriteria.enteredVia) return false;
        if ((filterCriteria.selectedTypes?.length ?? 0) > 0) {
          if (!filterCriteria.selectedTypes?.includes(t.type || '')) return false;
        }

        if (filterCriteria.type && filterCriteria.type !== 'All' && t.type !== filterCriteria.type) return false;
        
        if (!isTransactionInDateRange(t, filterCriteria.startDate, filterCriteria.endDate)) return false;
        if (filterCriteria.minAmount !== undefined && t._normalized.absAmount < filterCriteria.minAmount) return false;
        if (filterCriteria.maxAmount !== undefined && t._normalized.absAmount > filterCriteria.maxAmount) return false;
      }

      // Smart Multi-Token Search Logic (Conjunctive & Precision Engine)
      if (hasSearch) {
        let isMatch = true;

        // A. Key-Value & Directive Filters (category, account, project, type, status, class, location, payee, vendor, tag, min, max, is)
        if (keyValues['category'] || keyValues['account']) {
          const target = keyValues['category'] || keyValues['account'];
          // any line of the entry: what left the bank is on the bank's line, wherever it stands
          if (!t.lines?.some(l => [resolveAccountName(accounts, l.accountId, l.accountName), accountsById.get(l.accountId)?.code].some(text => normalizeSearchText(text).includes(target)))) {
            isMatch = false;
          }
        }

        if (isMatch && labelAsks.length && !labelSearch.meets(t, labelAsks)) isMatch = false;

        if (isMatch && keyValues['type']) {
          const tType = normalizeSearchText((t.type || ''));
          if (tType !== keyValues['type']) isMatch = false;
        }

        if (isMatch && keyValues['status']) {
          const tStatus = normalizeSearchText((t.status || ''));
          if (tStatus !== keyValues['status']) isMatch = false;
        }

        if (isMatch && (['payee', 'customer', 'vendor'] as const).some(side => keyValues[side] && !partyMeets(t, side, keyValues[side]))) isMatch = false;

        if (isMatch && keyValues['tag']) {
          const targetTag = keyValues['tag'];
          const hasTag = (t.tags && t.tags.some((tg: string) => normalizeSearchText(tg).includes(targetTag))) ||
            t.lines?.some((l) => l.tags && l.tags.some((tg: string) => normalizeSearchText(tg).includes(targetTag)));
          if (!hasTag) isMatch = false;
        }

        if (isMatch && keyValues['code']) {
          const targetCode = keyValues['code'];
          if (!(t.lines || []).some(l => normalizeSearchText(accountsById.get(l.accountId)?.code) === targetCode || normalizeSearchText(l.accountId).includes(targetCode))) {
            isMatch = false;
          }
        }

        if (isMatch && keyValues['id']) {
          if (!normalizeSearchText(t.id).includes(keyValues['id'])) isMatch = false;
        }

        if (isMatch && keyValues['min']) {
          const minVal = typedNumber(keyValues['min']);
          if (!Number.isNaN(minVal) && t._normalized.absAmount < minVal) isMatch = false;
        }

        if (isMatch && keyValues['max']) {
          const maxVal = typedNumber(keyValues['max']);
          if (!Number.isNaN(maxVal) && t._normalized.absAmount > maxVal) isMatch = false;
        }

        // Boolean 'is:' directives
        if (isMatch && keyValues['is']) {
          const isDirective = keyValues['is'];
          if (isDirective === 'pending' && t.status !== 'pending') isMatch = false;
          else if (isDirective === 'posted' && t.status !== 'completed' && (t.status as string) !== 'posted') isMatch = false;
          else if (isDirective === 'cleared' && !t.isCleared) isMatch = false;
          else if (isDirective === 'reconciled' && t.status !== 'reconciled' && !t.isCleared) isMatch = false;
          else if (isDirective === 'unbalanced') {
            const isUnbalanced = LedgerEngine.auditTransaction(t as Transaction, accountMap).some((err: string) => normalizeSearchText(err).includes('unbalanced') || normalizeSearchText(err).includes('imbalance'));
            if (!isUnbalanced) isMatch = false;
          }
          else if (isDirective === 'error') {
            const auditErrors = LedgerEngine.auditTransaction(t as Transaction, accountMap);
            if (auditErrors.length === 0) isMatch = false;
          }
          else if (isDirective === 'ghost' || isDirective === 'forecast') {
            if (t.type !== 'forecast' && !t.metadata?.isGhost) isMatch = false;
          }
          else if (isDirective === 'split') {
            if (!t.lines || t.lines.length <= 2) isMatch = false;
          }
        }

        // B. Amount Heuristics
        if (isMatch && opVal) {
          const amt = t._normalized.absAmount;
          if (opVal.op === '>' && !(amt > opVal.val)) isMatch = false;
          else if (opVal.op === '>=' && !(amt >= opVal.val)) isMatch = false;
          else if (opVal.op === '<' && !(amt < opVal.val)) isMatch = false;
          else if (opVal.op === '<=' && !(amt <= opVal.val)) isMatch = false;
          else if (opVal.op === '=' && !(Math.abs(amt - opVal.val) < 0.01)) isMatch = false;
        } 
        else if (isMatch && textOp) {
          const actualAmt = t._normalized.absAmount;
          if (textOp.op === '>') { if (!(actualAmt > textOp.val)) isMatch = false; }
          else if (textOp.op === '>=') { if (!(actualAmt >= textOp.val)) isMatch = false; }
          else if (textOp.op === '<') { if (!(actualAmt < textOp.val)) isMatch = false; }
          else if (textOp.op === '<=') { if (!(actualAmt <= textOp.val)) isMatch = false; }
          else if (textOp.op === '~') { if (!(actualAmt >= textOp.val * 0.9 && actualAmt <= textOp.val * 1.1)) isMatch = false; }
        }
        else if (isMatch && rangeMatch) {
          const amt = t._normalized.absAmount;
          if (amt < rangeMin || amt > rangeMax) isMatch = false;
        }

        // C. Statistical Anchors
        if (isMatch && averageMatch) {
          const rel = normalizeSearchText(averageMatch[1]);
          if (rel === 'above' && t._normalized.absAmount <= thresholds.avg) isMatch = false;
          if (rel === 'below' && t._normalized.absAmount >= thresholds.avg) isMatch = false;
        }
        if (isMatch && percentileMatch) {
          const side = normalizeSearchText(percentileMatch[1]);
          const pct = percentileMatch[2];
          const amt = t._normalized.absAmount;
          if (side === 'top') {
            const threshold = pct === '10' ? thresholds.percentiles.top10 : pct === '25' ? thresholds.percentiles.top25 : (thresholds.percentiles.top25 * 0.5);
            if (amt < threshold) isMatch = false;
          } else if (side === 'bottom') {
            const threshold = pct === '10' ? thresholds.percentiles.bottom10 : pct === '25' ? (thresholds.percentiles.bottom10 * 2) : (thresholds.percentiles.bottom10 * 3);
            if (amt > threshold) isMatch = false;
          }
        }

        // D. Temporal Vectoring
        if (isMatch && monthMatch) {
          if (!(t.date || '').includes(`-${parsedMonthStr}-`)) isMatch = false;
        }
        if (isMatch && yearMatch) {
          if (!(t.date || '').startsWith(yearMatch[1])) isMatch = false;
        }
        if (isMatch && relativeTimeMatch) {
          const tDateStr = t.date || '';
          if (parsedRelativeRel === 'this month') {
             const tYear = Number.parseInt(tDateStr.substring(0, 4), 10);
             const tMonth = Number.parseInt(tDateStr.substring(5, 7), 10) - 1;
             if (tMonth !== parsedNowMonth || tYear !== parsedNowYear) isMatch = false;
          } else if (parsedRelativeRel === 'last month') {
             const lm = parsedNowMonth === 0 ? 11 : parsedNowMonth - 1;
             const lmy = parsedNowMonth === 0 ? parsedNowYear - 1 : parsedNowYear;
             const tYear = Number.parseInt(tDateStr.substring(0, 4), 10);
             const tMonth = Number.parseInt(tDateStr.substring(5, 7), 10) - 1;
             if (tMonth !== lm || tYear !== lmy) isMatch = false;
          } else if (parsedRelativeRel === 'this year') {
             const tYear = Number.parseInt(tDateStr.substring(0, 4), 10);
             if (tYear !== parsedNowYear) isMatch = false;
          } else if (parsedRelativeRel === 'last year') {
             const tYear = Number.parseInt(tDateStr.substring(0, 4), 10);
             if (tYear !== parsedNowYear - 1) isMatch = false;
          } else if (parsedRelativeRel === 'last 30 days') {
             const tTime = parseLocalDate(tDateStr).getTime();
             const diffDays = Math.floor((parsedNowTime - tTime) / (1000 * 60 * 60 * 24));
             if (diffDays < 0 || diffDays > 30) isMatch = false;
          } else if (parsedRelativeRel === 'last 7 days') {
             const tTime = parseLocalDate(tDateStr).getTime();
             const diffDays = Math.floor((parsedNowTime - tTime) / (1000 * 60 * 60 * 24));
             if (diffDays < 0 || diffDays > 7) isMatch = false;
          } else if (parsedRelativeRel === 'yesterday') {
             const yesterday = new Date(parsedNow);
             yesterday.setDate(yesterday.getDate() - 1);
             if (tDateStr !== format(yesterday, 'yyyy-MM-dd')) isMatch = false;
          } else if (parsedRelativeRel === 'this week') {
             const tDateObj = parseLocalDate(tDateStr);
             const dayOfWeek = parsedNow.getDay() || 7;
             const startOfWeek = new Date(parsedNow);
             startOfWeek.setDate(parsedNow.getDate() - dayOfWeek + 1);
             startOfWeek.setHours(0,0,0,0);
             if (tDateObj < startOfWeek || tDateObj > parsedNow) isMatch = false;
          } else if (parsedRelativeRel === 'last week') {
             const tDateObj = parseLocalDate(tDateStr);
             const dayOfWeek = parsedNow.getDay() || 7;
             const startOfThisWeek = new Date(parsedNow);
             startOfThisWeek.setDate(parsedNow.getDate() - dayOfWeek + 1);
             startOfThisWeek.setHours(0,0,0,0);
             const startOfLastWeek = new Date(startOfThisWeek);
             startOfLastWeek.setDate(startOfLastWeek.getDate() - 7);
             if (tDateObj < startOfLastWeek || tDateObj >= startOfThisWeek) isMatch = false;
          } else if (parsedRelativeRel === 'ytd') {
             const tYear = Number.parseInt(tDateStr.substring(0, 4), 10);
             const tDateObj = parseLocalDate(tDateStr);
             if (tYear !== parsedNowYear || tDateObj > parsedNow) isMatch = false;
          } else if (parsedRelativeRel === 'today') {
             if (tDateStr !== parsedTodayStr) isMatch = false;
          }
        }
        if (isMatch && quarterMatch) {
          const q = normalizeSearchText(quarterMatch[1]);
          const tDateStr = t.date || '';
          const tMonth = Number.parseInt(tDateStr.substring(5, 7), 10) - 1;
          if (q === 'q1' && tMonth > 2) isMatch = false;
          else if (q === 'q2' && (tMonth < 3 || tMonth > 5)) isMatch = false;
          else if (q === 'q3' && (tMonth < 6 || tMonth > 8)) isMatch = false;
          else if (q === 'q4' && tMonth < 9) isMatch = false;
        }
        if (isMatch && dateRangeMatch) {
          const start = dateRangeMatch[1];
          const end = dateRangeMatch[2];
          if (!isTransactionInDateRange(t, start, end)) isMatch = false;
        }
        if (isMatch && sinceDateMatch) {
          const start = sinceDateMatch[2];
          if (!isTransactionInDateRange(t, start, undefined)) isMatch = false;
        }
        if (isMatch && beforeDateMatch) {
          const end = beforeDateMatch[2];
          if (!isTransactionInDateRange(t, undefined, end)) isMatch = false;
        }

        // E. String Directives
        if (isMatch && startsWithMatch) {
            if (!normalizeSearchText((t.description || '')).startsWith(queryStartsWith)) isMatch = false;
        }
        if (isMatch && endsWithMatch) {
            if (!normalizeSearchText((t.description || '')).endsWith(queryEndsWith)) isMatch = false;
        }
        if (isMatch && containsMatch) {
            if (!normalizeSearchText((t.description || '')).includes(queryContains)) isMatch = false;
        }
        if (isMatch && errorMatch) {
           const auditErrors = LedgerEngine.auditTransaction(t as Transaction, accountMap);
           if (auditErrors.length === 0) isMatch = false;
        }

        // F. Negative Terms (-term or NOT term)
        if (isMatch && negativeTerms.length > 0) {
          for (const negKw of negativeTerms) {
            if (checkKeywordMatch(t, negKw)) {
              isMatch = false;
              break;
            }
          }
        }

        // G. Free-Text Keywords (all must match; "house-1 or house-2" is either)
        if (isMatch && freeTextKeywords.length > 0) {
          isMatch = holdText.has(t.id) || wordGroups.every(words => words.some(kw => checkKeywordMatch(t, kw)));
        }

        return isMatch;
      }

      return true;
    });
  }
}

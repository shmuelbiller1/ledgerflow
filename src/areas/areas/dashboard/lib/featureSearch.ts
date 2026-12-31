import { normalizeSearchText } from './textNormalization';
import type { PinnedPage } from './pinnedPages';

/** Where a feature belongs in the menu. */
export type FeatureAreaId = 'sales' | 'purchases' | 'banking' | 'accounting' | 'reports' | 'settings' | 'other';

/** Workspace roles used by permission metadata (same list as the server command roles). */
export const FEATURE_ROLES = ['owner', 'accountant', 'bookkeeper', 'viewer'] as const;
export type FeatureRole = typeof FEATURE_ROLES[number];

/** What the person gets when they choose an entry. */
export type FeatureActionId =
  | 'newInvoice' | 'newEstimate' | 'newBill' | 'newBills' | 'newPurchaseOrder' | 'newExpenseClaim'
  | 'newCustomer' | 'newVendor' | 'journalEntry'
  | 'recordExpense' | 'importBank' | 'reconcile' | 'estimateToInvoice'
  | 'bringBooks' | 'severalCompanies' | 'whoOwesMe' | 'whoDoIOwe';

export type FeatureAvailability = 'available' | 'module-off' | 'permission-limited' | 'developer-only';

export interface FeaturePermission {
  /** Roles that may see and use the entry. */
  roles: FeatureRole[];
  ownerOnly: boolean;
  developerOnly: boolean;
  /** Viewers may open the page but cannot run this action. */
  editRequired: boolean;
}

export interface FeatureEntry {
  /** Stable id, never translated: `page:<tab>[:<sub>]` or `action:<name>`. */
  id: string;
  kind: 'page' | 'action';
  area: FeatureAreaId;
  /** Names in every supported language, from the registry or the text table. */
  labels: Record<string, string>;
  descriptions: Record<string, string>;
  synonyms: Record<string, string[]>;
  /** Words already in the page index (folded). Kept beside the entry, not inside the label. */
  keywords?: string;
  page?: PinnedPage;
  actionId?: FeatureActionId;
  availability: FeatureAvailability;
  /** Why the entry is available or not, in the reader's language. */
  availabilityReason: string;
  /** The module this entry belongs to, when any, and its enabled state. */
  moduleId?: string;
  moduleEnabled: boolean;
  /** Business types the registry recommends for this entry; `['*']` means any. */
  businessTypes: string[];
  permission: FeaturePermission;
  /** Stable hash or subpage route for the destination/action. */
  route: string;
  disabledModuleId?: string;
  /** The screen that explains how to get access, when the entry is not available here. */
  guidancePage?: PinnedPage;
}

export interface FeatureSearchOptions {
  language?: string;
  /** Results below this score are dropped. Default 5. */
  minScore?: number;
  limit?: number;
}

export interface FeatureSearchResult {
  entry: FeatureEntry;
  score: number;
  confidence: 'high' | 'medium' | 'low';
  /** The query words that matched, for "why this suggestion" context. */
  matched: string[];
}

/** Comparison-only folding shared by every feature search. */
export function foldFeatureText(text: string): string {
  return normalizeSearchText(text)
    .replace(/&/g, ' and ')
    .replace(/[_\-/]+/g, ' ')
    .replace(/[.,:;()'"!?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOP_WORDS = new Set([
  // English question and helper words
  'a', 'an', 'the', 'to', 'of', 'for', 'on', 'in', 'at', 'with', 'and', 'or', 'by', 'is', 'are', 'am',
  'how', 'do', 'does', 'i', 'we', 'you', 'my', 'our', 'me', 'can', 'could', 'would', 'should', 'please',
  'where', 'find', 'open', 'go', 'show', 'want', 'need', 'get', 'make', 'take', 'there', 'it', 'this', 'that',
  'cannot', 'cant', 'dont', 'doesnt', 'send', 'create', 'start', 'add', 'enter', 'record', 'use', 'using',
  'something', 'feature', 'tool', 'page', 'screen', 'option', 'button', 'new',
]);

/** Query words used for matching, without question/helper words (unless that would remove everything). */
function contentTokensFromFolded(folded: string): string[] {
  const all = folded.split(' ').filter(Boolean);
  const kept = all.filter(word => !STOP_WORDS.has(word));
  return kept.length ? kept : all;
}

export function contentTokens(query: string): string[] {
  return contentTokensFromFolded(foldFeatureText(query));
}

function levenshtein(a: string, b: string, max: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      current.push(value);
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return max + 1;
    previous = current;
  }
  return previous[b.length];
}

/** Max edits allowed for a word of this length: none for short words, one or two for longer ones. */
function typoBudget(word: string): number {
  if (word.length < 4) return 0;
  if (word.length <= 6) return 1;
  return 2;
}

/** Singular/plural forms of one word, so "bill" and "bills" and "currency" and "currencies" match as exact. */
const wordFormsCache = new Map<string, readonly string[]>();
function wordForms(word: string): readonly string[] {
  const cached = wordFormsCache.get(word);
  if (cached) return cached;
  const forms = new Set<string>([word]);
  if (word.length > 3 && word.endsWith('ies')) forms.add(`${word.slice(0, -3)}y`);
  if (word.length > 3 && word.endsWith('es')) forms.add(word.slice(0, -2));
  if (word.length > 2 && word.endsWith('s') && !word.endsWith('ss')) forms.add(word.slice(0, -1));
  const list = [...forms];
  wordFormsCache.set(word, list);
  return list;
}

function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const left = wordForms(a);
  const right = wordForms(b);
  return left.some(form => right.includes(form));
}

/** True when two already-folded phrases name the same thing, allowing singular/plural word forms. */
function sameFoldedPhrase(leftText: string, rightText: string): boolean {
  const left = leftText.split(' ').filter(Boolean);
  const right = rightText.split(' ').filter(Boolean);
  if (!left.length || left.length !== right.length) return false;
  return left.every((word, index) => sameWord(word, right[index]));
}

/** True when two phrases name the same thing, allowing singular/plural word forms. */
export function sameFeaturePhrase(a: string, b: string): boolean {
  return sameFoldedPhrase(foldFeatureText(a), foldFeatureText(b));
}

function wordMatches(queryWord: string, words: string[], allowTypo = true): 'exact' | 'prefix' | 'typo' | null {
  for (const word of words) {
    if (sameWord(word, queryWord)) return 'exact';
  }
  const queryForms = wordForms(queryWord);
  if (queryWord.length >= 3) {
    for (const word of words) {
      if (wordForms(word).some(form => form.startsWith(queryWord) || (form.length >= 4 && queryWord.startsWith(form))
        || queryForms.some(query => form.startsWith(query) || (form.length >= 4 && query.startsWith(form))))) return 'prefix';
    }
  } else {
    for (const word of words) {
      if (word.includes(queryWord)) return 'prefix';
    }
  }
  const budget = allowTypo ? typoBudget(queryWord) : 0;
  if (budget > 0) {
    for (const word of words) {
      if (wordForms(word).some(form => queryForms.some(query => levenshtein(query, form, budget) <= budget))) return 'typo';
    }
  }
  return null;
}

interface EntryFields {
  label: string[];
  labelText: string;
  labelPreferred: string;
  synonymText: string[];
  synonymPhrases: string[];
  multiWordSynonymPhrases: string[];
  descriptionText: string[];
  keywordText: string[];
  keywordPhrase: string;
  all: string[];
}

const fieldsCache = new WeakMap<FeatureEntry, Map<string, EntryFields>>();

function fieldsFor(entry: FeatureEntry, language: string): EntryFields {
  let byLanguage = fieldsCache.get(entry);
  if (!byLanguage) {
    byLanguage = new Map();
    fieldsCache.set(entry, byLanguage);
  }
  const cached = byLanguage.get(language);
  if (cached) return cached;
  const preferred = entry.labels[language] || entry.labels.en || '';
  const otherLabels = Object.entries(entry.labels).filter(([code]) => code !== language).map(([, value]) => value);
  const synonymsFor = (code: string) => entry.synonyms[code] ?? [];
  const descriptionsFor = (code: string) => entry.descriptions[code] ?? '';
  const foldWords = (value: string) => foldFeatureText(value).split(' ').filter(Boolean);
  const uniqueWords = (values: string[]) => [...new Set(values)];
  const preferredSynonyms = uniqueWords(synonymsFor(language).flatMap(foldWords));
  const otherSynonyms = uniqueWords(Object.entries(entry.synonyms).filter(([code]) => code !== language).flatMap(([, values]) => values).flatMap(foldWords));
  const keywordWords = uniqueWords(foldFeatureText(entry.keywords || '').split(' ').filter(Boolean));
  const labelText = foldFeatureText([preferred, ...otherLabels].join(' '));
  const descriptionValues = [...new Set([descriptionsFor(language), ...Object.entries(entry.descriptions).filter(([code]) => code !== language).map(([, value]) => value)].filter(Boolean))];
  const descriptionText = uniqueWords(descriptionValues.flatMap(foldWords));
  const synonymPhrases = Object.entries(entry.synonyms).flatMap(([, values]) => values)
    .map(value => foldFeatureText(value))
    .filter(Boolean);
  const label = uniqueWords(labelText.split(' ').filter(Boolean));
  const fields: EntryFields = {
    label,
    labelText,
    labelPreferred: foldFeatureText(preferred),
    synonymText: uniqueWords([...preferredSynonyms, ...otherSynonyms]),
    synonymPhrases: [...new Set(synonymPhrases)],
    multiWordSynonymPhrases: synonymPhrases.filter(phrase => phrase.split(' ').length >= 2),
    descriptionText,
    keywordText: keywordWords,
    keywordPhrase: ` ${foldFeatureText(entry.keywords || '')} `,
    all: label.concat(preferredSynonyms, otherSynonyms, descriptionText, keywordWords),
  };
  byLanguage.set(language, fields);
  return fields;
}

/** One entry's score for a query, in a fixed deterministic way. */
export function scoreFeature(entry: FeatureEntry, query: string, language = 'en'): { score: number; matched: string[] } | null {
  const folded = foldFeatureText(query);
  if (!folded) return null;
  const tokens = contentTokensFromFolded(folded);
  if (tokens.length === 0) return null;
  const fields = fieldsFor(entry, language);
  let score = 0;
  const matched: string[] = [];

  if (sameFoldedPhrase(fields.labelPreferred, folded)) score += 120;
  else if (fields.synonymPhrases.some(value => sameFoldedPhrase(value, folded))) score += 90;
  else if (fields.labelPreferred && folded.length >= 3 && fields.labelPreferred.includes(folded)) score += 35;
  else if (fields.labelText.includes(` ${folded} `) || fields.labelText === folded) score += 45;

  // A request typed as a whole sentence ("how do I send an invoice") still matches the stored phrase.
  const phrase = tokens.join(' ');
  if (tokens.length > 1 && phrase.length >= 4) {
    for (const word of fields.synonymText) {
      if (word === phrase) { score += 25; break; }
    }
    for (const value of fields.multiWordSynonymPhrases) {
      if (folded.includes(value) || value.includes(phrase)) {
        score += 45;
        break;
      }
    }
    if (folded.length >= 4 && fields.keywordPhrase.includes(` ${phrase} `)) score += 18;
  }

  let unmatched = 0;
  let strongMatch = false;
  for (const token of tokens) {
    let best = 0;
    const labelHit = wordMatches(token, fields.label);
    if (labelHit === 'exact') best = 14;
    else if (labelHit === 'prefix') best = 8;
    else if (labelHit === 'typo') best = 5;
    if (best) {
      score += best;
      matched.push(token);
      strongMatch = true;
      continue;
    }
    const synHit = wordMatches(token, fields.synonymText);
    if (synHit === 'exact') { score += 10; matched.push(token); strongMatch = true; continue; }
    if (synHit === 'prefix') { score += 6; matched.push(token); strongMatch = true; continue; }
    if (synHit === 'typo') { score += 4; matched.push(token); strongMatch = true; continue; }
    // Spelling-mistake matching is for names and synonyms only, not the long descriptions.
    const descHit = wordMatches(token, fields.descriptionText, false);
    if (descHit === 'exact') { score += 8; matched.push(token); continue; }
    if (descHit === 'prefix') { score += 5; matched.push(token); continue; }
    const keyHit = wordMatches(token, fields.keywordText, false);
    if (keyHit === 'exact') { score += 6; matched.push(token); continue; }
    if (keyHit === 'prefix') { score += 4; matched.push(token); continue; }
    unmatched++;
  }

  // Every meaningful word should contribute; one missing word lowers the result but does not hide a good match.
  if (unmatched > 0 && !strongMatch) score = Math.floor(score / (unmatched + 1));
  if (score <= 0) return null;
  return { score, matched };
}

/**
 * Search the customer-facing catalog: normalized text, synonyms, token matching, typo tolerance,
 * full sentences and deterministic ranking. It never talks to a server or another catalog.
 */
export function searchFeatures(
  query: string,
  catalog: readonly FeatureEntry[],
  options: FeatureSearchOptions = {},
): FeatureSearchResult[] {
  const language = options.language || 'en';
  const minScore = options.minScore ?? 5;
  const limit = options.limit ?? 20;
  const scored = catalog.flatMap(entry => {
    const result = scoreFeature(entry, query, language);
    if (!result || result.score < minScore) return [];
    const confidence: FeatureSearchResult['confidence'] = result.score >= 45 ? 'high' : result.score >= 14 ? 'medium' : 'low';
    return [{ entry, score: result.score, confidence, matched: result.matched }];
  });
  // On an equal score the page is the safer first answer: a job action is offered beside it,
  // not ahead of the everyday screen the person names (for example a misspelt "estimtes").
  const kindOrder = { page: 0, action: 1 };
  const labelLength = (entry: FeatureEntry) => (entry.labels[language] || entry.labels.en || '').length;
  return scored.sort((a, b) =>
    b.score - a.score
    || kindOrder[a.entry.kind] - kindOrder[b.entry.kind]
    || labelLength(a.entry) - labelLength(b.entry)
    || a.entry.id.localeCompare(b.entry.id, 'en')
  ).slice(0, limit);
}

/** High or medium results are safe to suggest without claiming certainty. */
export function confidentResults(results: readonly FeatureSearchResult[]): FeatureSearchResult[] {
  return results.filter(result => result.confidence !== 'low');
}

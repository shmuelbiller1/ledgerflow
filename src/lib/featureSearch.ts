import { normalizeSearchText } from './textNormalization';
import type { PinnedPage } from './pinnedPages';

/** Where a feature belongs in the menu. */
export type FeatureAreaId = 'sales' | 'purchases' | 'banking' | 'accounting' | 'reports' | 'settings' | 'other';

/** What the person gets when they choose an entry. */
export type FeatureActionId =
  | 'newInvoice' | 'newBill' | 'newCustomer' | 'newVendor' | 'journalEntry'
  | 'recordExpense' | 'importBank' | 'reconcile' | 'estimateToInvoice'
  | 'bringBooks' | 'severalCompanies' | 'whoOwesMe' | 'whoDoIOwe';

export type FeatureAvailability = 'available' | 'module-off' | 'permission-limited' | 'developer-only';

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
export function contentTokens(query: string): string[] {
  const all = foldFeatureText(query).split(' ').filter(Boolean);
  const kept = all.filter(word => !STOP_WORDS.has(word));
  return kept.length ? kept : all;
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

function wordMatches(queryWord: string, words: string[]): 'exact' | 'prefix' | 'typo' | null {
  for (const word of words) {
    if (word === queryWord) return 'exact';
  }
  if (queryWord.length >= 3) {
    for (const word of words) {
      if (word.startsWith(queryWord) || (word.length >= 4 && queryWord.startsWith(word))) return 'prefix';
    }
  } else {
    for (const word of words) {
      if (word.includes(queryWord)) return 'prefix';
    }
  }
  const budget = typoBudget(queryWord);
  if (budget > 0) {
    for (const word of words) {
      if (levenshtein(queryWord, word, budget) <= budget) return 'typo';
    }
  }
  return null;
}

interface EntryFields {
  label: string[];
  labelText: string;
  synonymText: string[];
  descriptionText: string[];
  keywordText: string[];
  all: string[];
}

function fieldsFor(entry: FeatureEntry, language: string): EntryFields {
  const preferred = entry.labels[language] || entry.labels.en || '';
  const otherLabels = Object.entries(entry.labels).filter(([code]) => code !== language).map(([, value]) => value);
  const synonymsFor = (code: string) => entry.synonyms[code] ?? [];
  const descriptionsFor = (code: string) => entry.descriptions[code] ?? '';
  const preferredSynonyms = synonymsFor(language).flatMap(value => foldFeatureText(value).split(' ').filter(Boolean));
  const otherSynonyms = Object.entries(entry.synonyms).filter(([code]) => code !== language).flatMap(([, values]) => values).flatMap(value => foldFeatureText(value).split(' ').filter(Boolean));
  const keywordWords = foldFeatureText(entry.keywords || '').split(' ').filter(Boolean);
  const labelText = foldFeatureText([preferred, ...otherLabels].join(' '));
  const descriptionText = [descriptionsFor(language), ...Object.entries(entry.descriptions).filter(([code]) => code !== language).map(([, value]) => value)]
    .flatMap(value => foldFeatureText(value).split(' ').filter(Boolean));
  return {
    label: labelText.split(' ').filter(Boolean),
    labelText,
    synonymText: [...preferredSynonyms, ...otherSynonyms],
    descriptionText,
    keywordText: keywordWords,
    all: labelText.split(' ').filter(Boolean).concat(preferredSynonyms, otherSynonyms, descriptionText, keywordWords),
  };
}

/** One entry's score for a query, in a fixed deterministic way. */
export function scoreFeature(entry: FeatureEntry, query: string, language = 'en'): { score: number; matched: string[] } | null {
  const folded = foldFeatureText(query);
  const tokens = contentTokens(query);
  if (!folded || tokens.length === 0) return null;
  const fields = fieldsFor(entry, language);
  const labelPreferred = foldFeatureText(entry.labels[language] || entry.labels.en || '');
  let score = 0;
  const matched: string[] = [];

  if (labelPreferred === folded) score += 120;
  else if (labelPreferred && folded.length >= 3 && labelPreferred.includes(folded)) score += 70;
  else if (fields.labelText.includes(` ${folded} `) || fields.labelText === folded) score += 55;

  // A word people type as a whole sentence ("how do I send an invoice") still matches the stored phrase.
  const phrase = tokens.join(' ');
  if (phrase.length >= 4) {
    for (const word of fields.synonymText) {
      if (word === phrase) { score += 25; break; }
    }
    for (const value of Object.values(entry.synonyms).flat()) {
      const foldedSyn = foldFeatureText(value);
      if (foldedSyn && foldedSyn.split(' ').length >= 2 && (folded.includes(foldedSyn) || foldedSyn.includes(phrase))) {
        score += 45;
        break;
      }
    }
    const keyPhrase = ` ${foldFeatureText(entry.keywords || '')} `;
    if (folded.length >= 4 && keyPhrase.includes(` ${phrase} `)) score += 18;
  }

  let unmatched = 0;
  let strongMatch = false;
  for (const token of tokens) {
    let best = 0;
    const labelHit = wordMatches(token, fields.label);
    if (labelHit === 'exact') best = 14;
    else if (labelHit === 'prefix') best = 8;
    else if (labelHit === 'typo') best = 22;
    if (best) {
      score += best;
      matched.push(token);
      strongMatch = true;
      continue;
    }
    const synHit = wordMatches(token, fields.synonymText);
    if (synHit === 'exact') { score += 10; matched.push(token); strongMatch = true; continue; }
    if (synHit === 'prefix') { score += 6; matched.push(token); strongMatch = true; continue; }
    if (synHit === 'typo') { score += 14; matched.push(token); strongMatch = true; continue; }
    const descHit = wordMatches(token, fields.descriptionText);
    if (descHit === 'exact') { score += 8; matched.push(token); continue; }
    if (descHit === 'prefix') { score += 5; matched.push(token); continue; }
    if (descHit === 'typo') { score += 4; matched.push(token); continue; }
    const keyHit = wordMatches(token, fields.keywordText);
    if (keyHit === 'exact') { score += 6; matched.push(token); continue; }
    if (keyHit === 'prefix') { score += 4; matched.push(token); continue; }
    if (keyHit === 'typo') { score += 4; matched.push(token); continue; }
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
  const kindOrder = { action: 0, page: 1 };
  return scored.sort((a, b) =>
    b.score - a.score
    || kindOrder[a.entry.kind] - kindOrder[b.entry.kind]
    || a.entry.id.localeCompare(b.entry.id, 'en')
  ).slice(0, limit);
}

/** High or medium results are safe to suggest without claiming certainty. */
export function confidentResults(results: readonly FeatureSearchResult[]): FeatureSearchResult[] {
  return results.filter(result => result.confidence !== 'low');
}

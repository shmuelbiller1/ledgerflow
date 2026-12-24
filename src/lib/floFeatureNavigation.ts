import { sameFeaturePhrase, type FeatureActionId, type FeatureEntry } from './featureSearch';
import { canUseFeature, guidanceFor } from './featureActions';
import { moduleOfTab, isModuleOn } from './modules';
import type { PinnedPage } from './pinnedPages';

/** Names a page or synonym may carry, including the "Report:" / "Settings:" prefix. */
function namesFor(entry: FeatureEntry, language: string): string[] {
  const label = entry.labels[language] || entry.labels.en || '';
  const bare = label.replace(/^(?:Report|Settings):\s*/i, '');
  return [label, bare, ...(entry.synonyms[language] || []), ...(entry.synonyms.en || [])].filter(Boolean);
}

export type FeatureNavigation =
  | { page: PinnedPage }
  | { actionId: FeatureActionId; label: string }
  | { message: 'unavailable'; page?: PinnedPage };

/**
 * Flo's page navigation (P2.8): reuse the same catalog as the menu.
 * Go to a page or offer an action only when the whole request names it or one of its synonyms, with
 * nothing left over. Everything else ("show me the biggest invoices", "show profit this month")
 * returns null so Flo answers the question instead of opening an unrelated screen.
 */
/**
 * The page name asked for in "open the sales page!" or "where is sales?", or null when the text is not
 * a request to open a page. One greedy capture has the known endings removed afterwards: no lazy
 * quantifier beside optional groups (Sonar: super-linear regex), and the same phrase as before.
 */
export function requestedFeaturePhrase(text: string): { opening: boolean; phrase: string } | null {
  const trimmed = text.trim();
  const opening = /^(?:open|show|go to|take me to)\s+(?:the\s+)?(.+)$/i.exec(trimmed);
  const match = opening ?? /^(?:where is|how do i get to)\s+(?:the\s+)?(.+)$/i.exec(trimmed);
  if (!match) return null;
  let phrase = match[1];
  const punctuation = /[.!?]$/.exec(phrase);
  if (punctuation) phrase = phrase.slice(0, -1);
  if (opening && /\s+page$/i.test(phrase)) phrase = phrase.replace(/\s+page$/i, '');
  const requested = phrase.trim();
  return requested ? { opening: Boolean(opening), phrase: requested } : null;
}

export function featureNavigation(
  text: string,
  catalog: readonly FeatureEntry[],
  context: { language?: string; modules?: Record<string, boolean>; isOwner?: boolean; developerMode?: boolean; role?: string | null },
): FeatureNavigation | null {
  const asked = requestedFeaturePhrase(text);
  if (!asked) return null;
  const { phrase: requested } = asked;
  const language = context.language || 'en';
  const exact = catalog.find(entry => namesFor(entry, language).some(name => sameFeaturePhrase(requested, name)));
  if (!exact) return null;
  if (!canUseFeature(exact, context, moduleOfTab, isModuleOn)) {
    return { message: 'unavailable', page: guidanceFor(exact) || undefined };
  }
  if (exact.page) return { page: exact.page };
  if (exact.actionId) return { actionId: exact.actionId, label: exact.labels[language] || exact.labels.en || exact.id };
  return { message: 'unavailable' };
}

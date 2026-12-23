import { sameFeaturePhrase, type FeatureEntry } from './featureSearch';
import { canUseFeature, guidanceFor } from './featureActions';
import { moduleOfTab, isModuleOn } from './modules';
import type { PinnedPage } from './pinnedPages';

/** Names a page or synonym may carry, including the "Report:" / "Settings:" prefix. */
function namesFor(entry: FeatureEntry, language: string): string[] {
  const label = entry.labels[language] || entry.labels.en || '';
  const bare = label.replace(/^(?:Report|Settings):\s*/i, '');
  return [label, bare, ...(entry.synonyms[language] || []), ...(entry.synonyms.en || [])].filter(Boolean);
}

/**
 * Flo's page navigation (P2.8): reuse the same catalog as the menu.
 * Go to a page only when the whole request names that page or one of its synonyms, with nothing
 * left over. Everything else ("show me the biggest invoices", "show profit this month") returns
 * null so Flo answers the question instead of opening an unrelated screen.
 */
export function featureNavigation(
  text: string,
  catalog: readonly FeatureEntry[],
  context: { language?: string; modules?: Record<string, boolean>; isOwner?: boolean; developerMode?: boolean; role?: string | null },
): { page: PinnedPage } | { message: 'unavailable'; page?: PinnedPage } | null {
  const trimmed = text.trim();
  const match = /^(?:open|show|go to|take me to)\s+(?:the\s+)?(.+?)(?:\s+page)?[.!?]?$/i.exec(trimmed)
    || /^(?:where is|how do i get to)\s+(?:the\s+)?(.+?)[.!?]?$/i.exec(trimmed);
  if (!match) return null;
  const requested = match[1].trim();
  if (!requested) return null;
  const language = context.language || 'en';
  const exact = catalog.find(entry => namesFor(entry, language).some(name => sameFeaturePhrase(requested, name)));
  if (!exact) return null;
  if (!canUseFeature(exact, context, moduleOfTab, isModuleOn)) {
    return { message: 'unavailable', page: guidanceFor(exact) || undefined };
  }
  if (exact.page) return { page: exact.page };
  return { message: 'unavailable' };
}

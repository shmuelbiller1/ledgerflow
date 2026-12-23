import { searchFeatures, type FeatureEntry } from './featureSearch';
import { canUseFeature, guidanceFor } from './featureActions';
import { moduleOfTab, isModuleOn } from './modules';
import type { PinnedPage } from './pinnedPages';

/**
 * Flo's page navigation (P2.8): reuse the same feature matcher and vetted catalog as the menu.
 * Only an available page or an action's own page is opened; restricted or missing features are
 * reported, never guessed and never executed as a mutation.
 */
export function featureNavigation(
  text: string,
  catalog: readonly FeatureEntry[],
  context: { language?: string; modules?: Record<string, boolean>; isOwner?: boolean; developerMode?: boolean; role?: string | null },
): { page: PinnedPage } | { message: 'unavailable'; page?: PinnedPage } | null {
  const match = /^(?:open|show|go to|take me to|find)\s+(?:the\s+)?(.+?)(?:\s+page)?[.!?]?$/i.exec(text.trim())
    || /^(?:where is|how do i get to)\s+(?:the\s+)?(.+?)[.!?]?$/i.exec(text.trim());
  if (!match) return null;
  const results = searchFeatures(match[1], catalog, { language: context.language || 'en', limit: 5 });
  const top = results.find(result => result.confidence !== 'low');
  if (!top) return null;
  const entry = top.entry;
  if (!canUseFeature(entry, context, moduleOfTab, isModuleOn)) {
    return { message: 'unavailable', page: guidanceFor(entry) || undefined };
  }
  if (entry.page) return { page: entry.page };
  return { message: 'unavailable' };
}

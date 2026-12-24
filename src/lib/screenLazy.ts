import { lazy, type ComponentType } from 'react';
import { wordsReady } from '../locales/load';

/**
 * `React.lazy` for a screen: it is first drawn once its words are in the page too. A screen drawn before that showed
 * English first, and a list it keeps (`useMemo` over a helper that writes sentences) stayed English for good.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the same bound as React.lazy's own
export function screenLazy<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(async () => {
    const screen = await load();
    await wordsReady();
    return screen;
  });
}

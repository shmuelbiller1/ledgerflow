import { createElement, Fragment, type ReactNode } from 'react';

/**
 * A row whose `{places}` are filled with parts of the screen — a link, a bold name, an amount in `<Money>` —
 * instead of plain values, so a sentence stays one row and each language puts the parts where its grammar wants:
 *
 * ```tsx
 * fillNodes(t('payRun.total'), { amount: <Money cents={total} currency={currency} /> })
 * ```
 *
 * A place with no value stays visible, like `fillPlaceholders` (src/locales/table.ts).
 */
export function fillNodes(text: string, values: Readonly<Record<string, ReactNode>>): ReactNode {
  const pieces = text
    .split(/(\{\w+\})/)
    .filter(piece => piece !== '')
    .map(piece => {
      const name = /^\{(\w+)\}$/.exec(piece)?.[1];
      return name !== undefined && Object.hasOwn(values, name) ? values[name] : piece;
    });
  // the pieces are children in order, not a list: the parts of a sentence never reorder within a language
  return createElement(Fragment, null, ...pieces);
}

import { Fragment, type ReactNode } from 'react';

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
export function fillNodes(text: string, values: Readonly<Record<string, ReactNode>>): ReactNode[] {
  return text
    .split(/(\{\w+\})/)
    .filter(piece => piece !== '')
    .map((piece, index) => {
      const name = /^\{(\w+)\}$/.exec(piece)?.[1];
      const node = name !== undefined && Object.hasOwn(values, name) ? values[name] : piece;
      // the pieces of one sentence never reorder within a language, so their place is their identity
      return <Fragment key={`${index}:${name ?? ''}`}>{node}</Fragment>;
    });
}

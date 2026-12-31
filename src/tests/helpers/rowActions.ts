import assert from 'node:assert/strict';
import { fireEvent, screen } from '@testing-library/react';

/** Shared assertion for the spread actions in the invoice and bill row-action menus. */
export function assertSpreadRowActions(
  kind: 'invoice' | 'bill',
  numbers: { spread: string; undo: string; draft: string },
): void {
  const trigger = (number: string) => screen.getByRole('button', {
    name: kind === 'invoice' ? `More actions for invoice ${number}` : `Actions for bill ${number}`,
  });
  const toggle = (number: string) => fireEvent.click(trigger(number));
  const item = (name: string) => screen.getByRole('menuitem', { name });
  const spreadLabel = (number: string) => `Spread ${kind} ${number} over months`;
  const undoLabel = (number: string) => `Undo the spread of ${kind} ${number}`;

  toggle(numbers.spread);
  assert.ok(item(spreadLabel(numbers.spread)));
  toggle(numbers.spread);
  toggle(numbers.undo);
  assert.ok(item(undoLabel(numbers.undo)));
  toggle(numbers.undo);
  assert.match(document.body.textContent || '', /Spread over 12 months from Jan 2026 · \d+ of 12 taken/);
  toggle(numbers.draft);
  assert.equal(screen.queryByRole('menuitem', { name: spreadLabel(numbers.draft) }), null);
  toggle(numbers.draft);
  toggle(numbers.spread);
  fireEvent.click(item(spreadLabel(numbers.spread)));
  assert.ok(screen.getByRole('dialog', { name: 'Spread over months' }));
}

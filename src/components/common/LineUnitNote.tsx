import React from 'react';
import { findInventoryItem } from '../../lib/invoiceLines';
import { lineUnitSummary } from '../../lib/units';
import type { InventoryItem } from '../../types';

interface LineUnitNoteProps {
  quantity?: number;
  itemId?: string;
  description?: string;
  items: InventoryItem[];
}

/**
 * A-32 (tracker M-13, CG-02): display-only unit, package count, and same-kind conversion note
 * beneath a document line's quantity input. Does not alter stock moves, cost, or line amounts.
 */
export function LineUnitNote({ quantity, itemId, description, items }: LineUnitNoteProps): React.ReactElement | null {
  if (quantity === undefined || !Number.isFinite(quantity) || quantity <= 0) return null;
  const matched = itemId
    ? items.find(item => item.id === itemId)
    : (description ? findInventoryItem(items, description) : undefined);
  if (!matched?.measurementUnit) return null;
  const text = lineUnitSummary(quantity, matched.measurementUnit, matched.unitsPerPackage);
  if (!text) return null;
  return (
    <p data-testid="line-unit-note" className="text-[11px] text-[var(--muted)] font-mono leading-tight mt-0.5">
      {text}
    </p>
  );
}

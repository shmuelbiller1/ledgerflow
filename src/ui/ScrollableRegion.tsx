import type { HTMLAttributes } from 'react';

export interface ScrollableRegionProps extends HTMLAttributes<HTMLDivElement> {
  /** Accessible name of the scroll region. */
  label: string;
}

/**
 * A named scroll region that keyboard users can focus and scroll (axe scrollable-region-focusable).
 * Callers pass `tabIndex={0}` and the size/scroll classes; the region renders them on its div.
 */
export function ScrollableRegion({ label, ...props }: ScrollableRegionProps) {
  return <div role="region" aria-label={label} {...props} />;
}

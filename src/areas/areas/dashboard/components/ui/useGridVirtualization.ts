import React, { useCallback, useEffect, useRef, useState } from 'react';

/** F-10: the height of one grid row (px-4 py-3 over a text-xs line). */
export const GRID_ROW_HEIGHT = 44;
const GRID_VIRTUAL_THRESHOLD = 80;
const GRID_OVERSCAN = 6;

interface UseGridVirtualizationOptions<T> {
  /** The scroll container the virtualizer measures and scrolls. */
  gridRef: React.RefObject<HTMLDivElement | null>;
  /** The rows in display order (already sorted/filtered/paginated; printing swaps in the full set). */
  visibleRows: T[];
  /** Card layout does not draw a table body, so there is nothing to window. */
  showCards: boolean;
  /** Printing renders the whole list, so windowing must be off. */
  printing: boolean;
}

export interface GridVirtualization<T> {
  scrollTop: number;
  viewportHeight: number;
  rowHeight: number;
  regionOverflows: boolean;
  virtualize: boolean;
  virtualStart: number;
  virtualEnd: number;
  virtualRows: T[];
  firstRowRef: React.RefObject<HTMLTableRowElement | null>;
  ensureIndexVisible: (index: number) => void;
  onGridScroll: React.UIEventHandler<HTMLDivElement>;
}

/**
 * F-10: window the table body. Below the threshold the whole (small) page renders as before; on a
 * large ledger only the rows inside the viewport plus a few of overscan are in the DOM, and the
 * spacers keep the scrollbar and the totals row exactly where they were.
 *
 * Windowing is gated on the region actually being a bounded scroll container: below the `lg`
 * breakpoint the table is not overflow-scrolled (the page scrolls instead), so scrolling the page
 * would never update `scrollTop` and the rows below the window would be unreachable. The region
 * overflows exactly when it has more content than its own box, which is the gate.
 */
export function useGridVirtualization<T>(
  { gridRef, visibleRows, showCards, printing }: UseGridVirtualizationOptions<T>,
): GridVirtualization<T> {
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(560);
  const [regionOverflows, setRegionOverflows] = useState(false);
  // F-10: row height is measured from the rendered rows (some cells are taller than the default
  // padding — a min-h-11 link, a wrapped description), not assumed. Window bounds, spacers, and
  // keyboard navigation all share this measured height.
  const [rowHeight, setRowHeight] = useState(GRID_ROW_HEIGHT);
  const firstRowRef = useRef<HTMLTableRowElement | null>(null);

  useEffect(() => {
    const node = gridRef.current;
    if (!node) return;
    const measure = () => setRegionOverflows(node.scrollHeight > node.clientHeight + 1);
    measure();
    node.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      node.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, [showCards, gridRef]);

  const effectiveRowHeight = rowHeight > 0 ? rowHeight : GRID_ROW_HEIGHT;
  const virtualize =
    !showCards && !printing && visibleRows.length > GRID_VIRTUAL_THRESHOLD && regionOverflows;
  const virtualStart = virtualize
    ? Math.max(0, Math.floor(scrollTop / effectiveRowHeight) - GRID_OVERSCAN)
    : 0;
  const virtualEnd = virtualize
    ? Math.min(visibleRows.length, Math.ceil((scrollTop + viewportHeight) / effectiveRowHeight) + GRID_OVERSCAN)
    : visibleRows.length;
  const virtualRows = virtualize ? visibleRows.slice(virtualStart, virtualEnd) : visibleRows;

  useEffect(() => {
    const row = firstRowRef.current;
    if (!row) return;
    const measure = () => {
      const h = row.getBoundingClientRect().height || GRID_ROW_HEIGHT;
      setRowHeight(h);
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(measure);
      observer.observe(row);
      return () => observer.disconnect();
    }
  }, [virtualize, virtualStart]);

  const ensureIndexVisible = useCallback((index: number) => {
    if (!virtualize || index < 0) return;
    const rowTop = index * effectiveRowHeight;
    setScrollTop(prev => {
      if (rowTop >= prev && rowTop + effectiveRowHeight <= prev + viewportHeight) return prev;
      const next = Math.max(0, rowTop - viewportHeight / 2 + effectiveRowHeight / 2);
      const node = gridRef.current;
      const own = node ? Object.getOwnPropertyDescriptor(node, 'scrollTop') : undefined;
      if (node && (!own || own.writable || Boolean(own.set))) node.scrollTop = next;
      return next;
    });
  }, [virtualize, effectiveRowHeight, viewportHeight, gridRef]);

  const onGridScroll = useCallback<React.UIEventHandler<HTMLDivElement>>(event => {
    const node = event.currentTarget;
    setScrollTop(node.scrollTop);
    setViewportHeight(node.clientHeight);
  }, []);

  return {
    scrollTop,
    viewportHeight,
    rowHeight: effectiveRowHeight,
    regionOverflows,
    virtualize,
    virtualStart,
    virtualEnd,
    virtualRows,
    firstRowRef,
    ensureIndexVisible,
    onGridScroll,
  };
}

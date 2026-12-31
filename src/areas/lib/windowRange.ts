/**
 * D-61: which rows of a long list to draw. Only the rows near the visible part of the scroll area are
 * drawn; spacers above and below keep the list its full height, so the scroll bar and the reader's
 * place stay true.
 *
 * All positions are in the same viewport pixels (getBoundingClientRect): `rowsTop` is where the first
 * row would start, `viewTop`/`viewBottom` are the visible band of whatever scrolls (the page or a
 * scrolling parent). `rowHeight` is the measured average height of a drawn row.
 */
export const WINDOW_THRESHOLD = 200;
export const WINDOW_OVERSCAN = 20;

/**
 * Something that reads every row from the page (the "Export displayed rows CSV" button) asks windowed lists
 * on that page to draw all their rows with ALL_ROWS_EVENT, reads them, then sends WINDOW_ROWS_EVENT to go
 * back to drawing the window. The lists commit synchronously, as they do on `beforeprint`.
 */
export const ALL_ROWS_EVENT = 'lf:draw-all-rows';
export const WINDOW_ROWS_EVENT = 'lf:draw-window-rows';

/** Run `read` while every windowed list on the page draws all of its rows. */
export function withAllRowsDrawn<T>(read: () => T): T {
  if (typeof window === 'undefined') return read();
  window.dispatchEvent(new window.Event(ALL_ROWS_EVENT));
  try { return read(); } finally { window.dispatchEvent(new window.Event(WINDOW_ROWS_EVENT)); }
}

export interface WindowInput {
  count: number;
  rowsTop: number;
  viewTop: number;
  viewBottom: number;
  rowHeight: number;
  overscan?: number;
}

export interface WindowRange {
  start: number;
  end: number;
}

export function windowRange({ count, rowsTop, viewTop, viewBottom, rowHeight, overscan = WINDOW_OVERSCAN }: WindowInput): WindowRange {
  if (count <= 0) return { start: 0, end: 0 };
  if (!(rowHeight > 0) || !Number.isFinite(rowsTop) || !Number.isFinite(viewTop) || !Number.isFinite(viewBottom)) {
    return { start: 0, end: count };
  }
  const first = Math.floor((viewTop - rowsTop) / rowHeight);
  const last = Math.ceil((viewBottom - rowsTop) / rowHeight);
  let start = Math.min(count, Math.max(0, first - overscan));
  let end = Math.min(count, Math.max(0, last + overscan));
  // The list is wholly above or below the visible band: keep one overscan's worth at the nearer end,
  // so the rows a reader scrolls to first are already there.
  if (end <= start) {
    if (last <= 0) { start = 0; end = Math.min(count, overscan); }
    else { end = count; start = Math.max(0, count - overscan); }
  }
  return { start, end };
}

/** The spacer heights that stand in for the rows not drawn. */
export function windowSpacers(range: WindowRange, count: number, rowHeight: number): { above: number; below: number } {
  return { above: range.start * rowHeight, below: Math.max(0, count - range.end) * rowHeight };
}

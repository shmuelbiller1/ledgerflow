import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ALL_ROWS_EVENT, WINDOW_ROWS_EVENT, WINDOW_THRESHOLD, windowRange, type WindowRange } from '../../lib/windowRange';

/**
 * D-61: draw only the rows of a long `RowTable` near the visible part of the screen.
 *
 * - Off until the list has more than WINDOW_THRESHOLD rows (the first R-5 page draws as it always has).
 * - Off while printing: the whole list prints (committed at once on `beforeprint`, as usePagedRows does).
 *   The same happens between ALL_ROWS_EVENT and WINDOW_ROWS_EVENT, so a displayed-rows export reads every row.
 * - Off where there is no layout (a row measures 0 px: a hidden panel, or a test DOM without layout),
 *   so every row is drawn there exactly as before.
 * - Works whether the page scrolls or a parent does (the nearest scrolling ancestor).
 */
const DEFAULT_ROW_HEIGHT = 36;
const FIRST_WINDOW = 60;

function scrollParent(node: HTMLElement): HTMLElement | null {
  for (let el = node.parentElement; el; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 1) return el;
  }
  return null;
}

export interface WindowedRows {
  /** Attach to the `<tbody>`. */
  bodyRef: React.RefObject<HTMLTableSectionElement | null>;
  /** Attach to the top spacer row (always rendered while windowing). */
  topRef: React.RefObject<HTMLTableRowElement | null>;
  windowing: boolean;
  range: WindowRange;
  rowHeight: number;
}

export function useWindowedRows(count: number, enabled: boolean): WindowedRows {
  const bodyRef = useRef<HTMLTableSectionElement | null>(null);
  const topRef = useRef<HTMLTableRowElement | null>(null);
  const [printing, setPrinting] = useState(false);
  const [noLayout, setNoLayout] = useState(false);
  const [rowHeight, setRowHeight] = useState(DEFAULT_ROW_HEIGHT);
  const [range, setRange] = useState<WindowRange>({ start: 0, end: Math.min(count, FIRST_WINDOW) });
  // whether this run of windowing has taken its first measurement (reset on resize and when windowing restarts)
  const measuredOnce = useRef(false);
  const windowing = enabled && !printing && !noLayout && count > WINDOW_THRESHOLD;

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    const before = () => flushSync(() => setPrinting(true));
    const after = () => setPrinting(false);
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    window.addEventListener(ALL_ROWS_EVENT, before);
    window.addEventListener(WINDOW_ROWS_EVENT, after);
    return () => {
      window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after);
      window.removeEventListener(ALL_ROWS_EVENT, before); window.removeEventListener(WINDOW_ROWS_EVENT, after);
    };
  }, [enabled]);

  const update = useCallback(() => {
    const body = bodyRef.current;
    const top = topRef.current;
    if (!body || !top) return;
    const drawn = body.querySelectorAll<HTMLTableRowElement>(':scope > tr[data-window-row]');
    const bottom = body.querySelector<HTMLTableRowElement>(':scope > tr[data-window-spacer="below"]');
    let height = rowHeight;
    if (drawn.length > 0) {
      const firstTop = drawn[0].getBoundingClientRect().top;
      const endTop = bottom ? bottom.getBoundingClientRect().top : drawn[drawn.length - 1].getBoundingClientRect().bottom;
      const measured = (endTop - firstTop) / drawn.length;
      if (!(measured > 0)) { setNoLayout(true); return; }
      // The first window sets the height; after that it may only go down. Feeding every window's average
      // back in could loop when rows differ in height (36 px rows, then 72 px rows: each estimate picks a
      // window that measures the other way). A height that only shrinks settles after a few steps, and a
      // smaller estimate draws more rows, so the drawn rows always cover the screen (Codex review of #1214).
      const first = !measuredOnce.current;
      measuredOnce.current = true;
      if (first ? Math.abs(measured - rowHeight) > rowHeight * 0.05 : measured < rowHeight * 0.95) { height = measured; setRowHeight(measured); }
    }
    const scroller = scrollParent(body);
    const view = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    const next = windowRange({ count, rowsTop: top.getBoundingClientRect().top, viewTop: view.top, viewBottom: view.bottom, rowHeight: height });
    setRange(prev => (prev.start === next.start && prev.end === next.end ? prev : next));
  }, [count, rowHeight]);

  // measured before paint, so a layout-less DOM never shows a cut list and a real one never jumps
  useLayoutEffect(() => { if (!windowing) measuredOnce.current = false; }, [windowing]);
  useLayoutEffect(() => { if (windowing) update(); }, [windowing, update, range]);

  useEffect(() => {
    if (!windowing) return;
    const body = bodyRef.current;
    if (!body) return;
    const target: HTMLElement | Window = scrollParent(body) ?? window;
    let frame = 0;
    const onScroll = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(update); };
    // a new width can rewrap every row: measure afresh
    const onResize = () => { measuredOnce.current = false; onScroll(); };
    target.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize);
    return () => { cancelAnimationFrame(frame); target.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onResize); };
  }, [windowing, update]);

  return { bodyRef, topRef, windowing, range: windowing ? { start: Math.min(range.start, count), end: Math.min(range.end, count) } : { start: 0, end: count }, rowHeight };
}

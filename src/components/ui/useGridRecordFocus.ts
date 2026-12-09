import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';

/** Reveal a linked row once data arrives, without trapping subsequent paging or virtual scrolling. */
export function useGridRecordFocus({ focusRowId, focusIndex, pageSizeInForce, pageIndex, rowIds, ensureIndexVisible,
  virtualize, virtualStart, virtualEnd, gridRef, setPageIndex, setActiveRowId }: {
  focusRowId?: string | null;
  focusIndex: number;
  pageSizeInForce: number;
  pageIndex: number;
  rowIds: string[];
  ensureIndexVisible: (index: number) => void;
  virtualize: boolean;
  virtualStart: number;
  virtualEnd: number;
  gridRef: RefObject<HTMLDivElement | null>;
  setPageIndex: Dispatch<SetStateAction<number>>;
  setActiveRowId: Dispatch<SetStateAction<string | null>>;
}) {
  const revealedRow = useRef<string | null>(null);
  const lastFocusRow = useRef<string | null>(null);
  useEffect(() => {
    if (lastFocusRow.current !== (focusRowId ?? null)) {
      lastFocusRow.current = focusRowId ?? null;
      revealedRow.current = null;
    }
    if (!focusRowId || revealedRow.current === focusRowId || focusIndex < 0) return;
    const page = Math.floor(focusIndex / pageSizeInForce);
    // External navigation depends on the loaded, sorted page.
    if (pageIndex !== page) { setPageIndex(page); return; }
    const localIndex = rowIds.indexOf(focusRowId);
    if (localIndex < 0) return;
    ensureIndexVisible(localIndex);
    if (virtualize && (localIndex < virtualStart || localIndex >= virtualEnd)) return;
    setActiveRowId(focusRowId);
    revealedRow.current = focusRowId;
    const timer = window.setTimeout(() => {
      Array.from(gridRef.current?.querySelectorAll<HTMLElement>('[data-grid-row-keyboard]') ?? [])
        .find(row => row.dataset.gridRowKeyboard === focusRowId)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [focusRowId, focusIndex, pageSizeInForce, pageIndex, rowIds, ensureIndexVisible, virtualize, virtualStart, virtualEnd, gridRef, setPageIndex, setActiveRowId]);
}

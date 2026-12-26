import React, { useEffect, useId, useRef, useState } from 'react';
import { brushIndex } from '../../lib/chartDrillShapes';
import { clampPercentWidth, percentWidthStyle } from '../../lib/percentBar';
import { isGridNavKey, moveGridFocus, startGridFocus, type GridFocus } from '../../lib/ledgerGridNav';
import type { ChartRow } from './ChartFrame';
import { chartsWords } from '../../locales/areas/charts';
import { useArea } from '../../locales/useArea';

type KeyboardSelection = { anchor: number; focus: GridFocus };
const selectionRange = ({ anchor, focus }: KeyboardSelection): [number, number] =>
  [Math.min(anchor, focus.index), Math.max(anchor, focus.index)];

export default function ChartDragBrush({ title, rows, start, end, onChange, describePoint }: {
  title: string; rows: ChartRow[]; start: number; end: number; onChange: (range: [number, number]) => void;
  describePoint?: (row: ChartRow) => string;
}) {
  const t = useArea(chartsWords);
  const id = useId();
  const anchor = useRef<number | null>(null);
  const regionRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<[number, number] | null>(null);
  const [keyboard, setKeyboard] = useState<KeyboardSelection | null>(null);
  const [from, to] = keyboard ? selectionRange(keyboard) : draft || [start, end];
  const index = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return brushIndex(event.clientX, box.left, box.width, rows.length);
  };
  const change = (event: React.PointerEvent<HTMLDivElement>) => {
    if (anchor.current === null) return;
    const next = index(event);
    setDraft([Math.min(anchor.current, next), Math.max(anchor.current, next)]);
  };
  const latest = useRef({ rows, keyboard, onChange });
  useEffect(() => {
    latest.current = { rows, keyboard, onChange };
  });
  useEffect(() => {
    const node = regionRef.current;
    if (!node) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target !== node || event.altKey || event.ctrlKey || event.metaKey) return;
      const state = latest.current;
      if (event.key === 'Escape') {
        if (!state.keyboard) return;
        event.preventDefault();
        setKeyboard(null);
        return;
      }
      if (!state.rows.length) return;
      if (!state.keyboard) {
        if (!isGridNavKey(event.key)) return;
        const started = startGridFocus(state.rows, ['point'], event.key === 'End' || event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? 'end' : 'start');
        if (!started) return;
        event.preventDefault();
        setKeyboard({ anchor: started.index, focus: started });
        return;
      }
      if (isGridNavKey(event.key)) {
        const next = moveGridFocus(state.keyboard.focus, event.key, ['point'], state.rows);
        event.preventDefault();
        if (!next) { setKeyboard(null); return; }
        setKeyboard({ anchor: event.shiftKey ? state.keyboard.anchor : next.index, focus: next });
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        state.onChange(selectionRange(state.keyboard));
        setKeyboard(null);
      }
    };
    node.addEventListener('keydown', onKeyDown);
    return () => node.removeEventListener('keydown', onKeyDown);
  }, []);
  const describe = (row: ChartRow | undefined) => row ? (describePoint?.(row) ?? row.label) : '';
  const keyboardText = keyboard
    ? from === to ? describe(rows[from]) : `${describe(rows[from])} – ${describe(rows[to])}`
    : '';
  // A brush over an empty report has no months to divide by: drawing the track from `rows.length`
  // would be a NaN width, which a browser drops (the block then fills the track). Nothing is drawn.
  const hasRows = rows.length > 0;
  const trackLeft = clampPercentWidth(hasRows ? (from / rows.length) * 100 : 0);
  const trackWidth = clampPercentWidth(hasRows ? ((to - from + 1) / rows.length) * 100 : 0);
  return <div className="space-y-1">
    <p className="text-sm">{t('chartDragBrush.dragSelectReportMonthsFrom')}</p>
    <div ref={regionRef} role="region" aria-label={t('chartDragBrush.dragBrush', { title })} aria-describedby={`${id}-keyboard-help`} tabIndex={0} className="relative min-h-11 w-full border border-[var(--line)] rounded-lg touch-none select-none cursor-crosshair overflow-hidden"
      onPointerDown={event => { if (event.button !== 0) return; setKeyboard(null); anchor.current = index(event); setDraft([anchor.current, anchor.current]); event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerMove={change}
      onPointerUp={event => { if (anchor.current === null) return; const next = index(event); onChange([Math.min(anchor.current, next), Math.max(anchor.current, next)]); anchor.current = null; setDraft(null); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
      onPointerCancel={() => { anchor.current = null; setDraft(null); }}
      onLostPointerCapture={() => { anchor.current = null; setDraft(null); }}>
      {hasRows && <div aria-hidden="true" className="absolute inset-y-0 bg-[var(--text)] opacity-15" style={{ left: `${trackLeft}%`, ...percentWidthStyle(trackWidth) }} />}
      <div aria-hidden="true" className="relative flex min-h-11 items-center justify-between px-2 text-xs"><span>{rows[0]?.label}</span><span>{rows[rows.length - 1]?.label}</span></div>
    </div>
    <p id={`${id}-keyboard-help`} className="sr-only">{t('chartDragBrush.keyboardHelp')}</p>
    {keyboardText && <p role="status" aria-live="polite" aria-label={keyboardText} className="sr-only">{keyboardText}</p>}
    <p aria-live="polite" className="text-sm">{t('chartDragBrush.selected', { label: rows[from]?.label, label2: rows[to]?.label })}</p>
  </div>;
}

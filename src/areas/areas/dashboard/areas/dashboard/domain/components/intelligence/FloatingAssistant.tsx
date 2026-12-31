import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, Move, Sparkles, X } from 'lucide-react';
import Copilot from './Copilot';
import { useDialog, useModalDialogOpen } from '../../hooks/useDialog';
import { useAssistantText } from './assistantText';
import { useUIStore } from '../../stores/useUIStore';

interface Box { x: number; y: number; width: number; height: number }
const margin = 8;
const phoneWidth = 768;
const isPhone = () => window.innerWidth < phoneWidth;
const edge = () => (isPhone() ? 0 : margin);
function clampBox(box: Box): Box {
  const pad = edge();
  const availableWidth = Math.max(1, window.innerWidth - pad * 2);
  const availableHeight = Math.max(1, window.innerHeight - pad * 2);
  const width = Math.min(availableWidth, Math.max(Math.min(300, availableWidth), box.width));
  const height = Math.min(availableHeight, Math.max(Math.min(280, availableHeight), box.height));
  return { width, height, x: Math.max(pad, Math.min(box.x, window.innerWidth - width - pad)), y: Math.max(pad, Math.min(box.y, window.innerHeight - height - pad)) };
}
function initialBox(): Box {
  // Desktop: open as a side panel that leaves the page usable beside it. Phone: fill the screen.
  if (isPhone()) return { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
  const width = Math.min(440, window.innerWidth - margin * 2);
  const height = Math.max(280, window.innerHeight - margin * 2);
  return clampBox({ x: window.innerWidth - width - 16, y: margin, width, height });
}

/** How far the round Ask Flo button was moved up from its corner, in px: part of the person's screen setup (layoutPreferences). */
const LAUNCHER_KEY = 'lf_flo_launcher_v1';
const MOVE_STEP = 24;
const highest = () => Math.max(0, window.innerHeight - 160);
const readRaised = () => {
  try { return Math.min(highest(), Math.max(0, Math.round(Number(localStorage.getItem(LAUNCHER_KEY))) || 0)); } catch { return 0; }
};
/** False in a browser that keeps nothing: the button then stays where it was moved until the page is left. */
const keepRaised = (px: number): boolean => {
  try { if (px) localStorage.setItem(LAUNCHER_KEY, String(px)); else localStorage.removeItem(LAUNCHER_KEY); return true; } catch { return false; }
};

/** Non-modal workspace companion: the underlying screen stays mounted and usable. */
export default function FloatingAssistant() {
  const [opened, setOpened] = useState(false);
  const [prefill, setPrefill] = useState<{ text: string; at: number } | null>(null);
  const floDraft = useUIStore(state => state.floDraft);
  const clearFloDraft = useUIStore(state => state.clearFloDraft);
  const t = useAssistantText();
  const [mounted, setMounted] = useState(false);
  const modalOpen = useModalDialogOpen();
  const [box, setBox] = useState<Box>(initialBox);
  const launcher = useRef<HTMLButtonElement>(null);
  // it can be dragged up or down (or moved with the arrow keys), so it never has to lie over a button somebody needs
  const [raised, setRaised] = useState(readRaised);
  const lift = useRef<{ y: number; from: number; moved: boolean } | null>(null);
  const moveTo = (px: number) => {
    const next = Math.min(highest(), Math.max(0, Math.round(px)));
    setRaised(next);
    keepRaised(next);
  };
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const keepInView = useCallback(() => { setBox(current => clampBox(current)); setRaised(current => Math.min(highest(), current)); }, []);
  useEffect(() => { window.addEventListener('resize', keepInView); return () => window.removeEventListener('resize', keepInView); }, [keepInView]);
  const open = () => { setMounted(true); setOpened(true); };
  useEffect(() => {
    if (!floDraft) return;
    const timer = setTimeout(() => {
      setPrefill(floDraft);
      setMounted(true);
      setOpened(true);
      clearFloDraft();
    }, 0);
    return () => clearTimeout(timer);
  }, [floDraft, clearFloDraft]);
  const close = () => { setOpened(false); requestAnimationFrame(() => launcher.current?.focus()); };
  const { dialogProps, titleId } = useDialog<HTMLElement>(close, opened, { modal: false });
  const resize = (delta: number) => setBox(current => clampBox({ ...current, width: current.width + delta, height: current.height + delta }));
  const panelChrome = (controls: React.ReactNode) => <>
    <button type="button" title={t('Drag to move, or use arrow keys')} aria-label={t('{title} — Move assistant; use arrow keys', { title: t('Flo · your AI assistant') })} className="flex min-h-11 min-w-11 flex-1 cursor-move touch-none items-center gap-1 rounded px-1 text-start text-sm font-bold focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
      onPointerDown={event => { if (event.button !== 0) return; event.currentTarget.setPointerCapture(event.pointerId); drag.current = { x: event.clientX, y: event.clientY, left: box.x, top: box.y }; }}
      onPointerMove={event => { const start = drag.current; if (start) setBox(current => clampBox({ ...current, x: start.left + event.clientX - start.x, y: start.top + event.clientY - start.y })); }}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
      onKeyDown={event => { const directions: Record<string, [number, number]> = { ArrowUp: [0, -20], ArrowDown: [0, 20], ArrowLeft: [-20, 0], ArrowRight: [20, 0] }; const direction = directions[event.key]; if (!direction) return; event.preventDefault(); setBox(current => clampBox({ ...current, x: current.x + direction[0], y: current.y + direction[1] })); }}>
      <Move aria-hidden="true" size={16} /> <span id={titleId} className="min-w-0 truncate"><span aria-hidden="true">Flo</span><span className="sr-only">{t('Flo · your AI assistant')}</span></span>
    </button>
    {controls}
    <button type="button" onClick={() => resize(-80)} aria-label={t('Make assistant smaller')} title={t('Make assistant smaller')} className="flex h-11 w-11 shrink-0 items-center justify-center rounded hover:bg-[var(--elevated)]"><Minimize2 aria-hidden="true" size={17} /></button>
    <button type="button" onClick={() => resize(80)} aria-label={t('Make assistant bigger')} title={t('Make assistant bigger')} className="flex h-11 w-11 shrink-0 items-center justify-center rounded hover:bg-[var(--elevated)]"><Maximize2 aria-hidden="true" size={17} /></button>
    <button type="button" onClick={close} aria-label={t('Minimize assistant')} title={t('Minimize assistant')} className="flex h-11 w-11 shrink-0 items-center justify-center rounded hover:bg-[var(--elevated)]"><X aria-hidden="true" size={18} /></button>
  </>;
  return <>
    <button ref={launcher} hidden={opened || modalOpen} type="button" title={t('Drag up or down, or use the arrow keys')} style={raised ? { marginBottom: raised } : undefined}
      onClick={() => { if (lift.current?.moved) { lift.current = null; return; } open(); }}
      onPointerDown={e => { lift.current = { y: e.clientY, from: raised, moved: false }; e.currentTarget.setPointerCapture?.(e.pointerId); }}
      onPointerMove={e => { const at = lift.current; if (!at || !e.buttons) return; if (at.moved || Math.abs(e.clientY - at.y) > 6) { at.moved = true; moveTo(at.from + at.y - e.clientY); } }}
      onPointerCancel={() => { lift.current = null; }}
      onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); moveTo(raised + (e.key === 'ArrowUp' ? MOVE_STEP : -MOVE_STEP)); } else lift.current = null; }}
      aria-expanded={opened} aria-controls="floating-assistant" className="btn-tonal fixed bottom-20 md:bottom-28 lg:bottom-20 end-4 z-[45] touch-none text-sm font-semibold text-[var(--text)] shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] print:hidden"><span className="inline-flex items-center gap-2"><Sparkles aria-hidden="true" size={18} /> {t('Ask Flo')}</span></button>
    {mounted && <aside {...dialogProps} id="floating-assistant" hidden={!opened || modalOpen} style={{ left: box.x, top: box.y, width: box.width, height: box.height }} className="fixed z-[80] flex flex-col overflow-hidden rounded-none border-0 bg-[var(--surface)] text-[var(--text)] shadow-none md:rounded-xl md:border md:border-[var(--line)] md:shadow-2xl print:hidden">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <Copilot preservePage initialQuestion={prefill?.text} panelVisible={opened && !modalOpen} panelWidth={box.width} panelChrome={panelChrome} />
      </div>
    </aside>}
  </>;
}

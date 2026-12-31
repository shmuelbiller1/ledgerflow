import { useRef, useState, type HTMLAttributes, type TouchEvent } from 'react';

/** How far the finger goes before letting go does something, at most a third of the row. */
const ENOUGH = 96;
/** A first movement shorter than this could still be a tap or a scroll. */
const STARTS_AT = 12;
/** The phone's own "back" gesture begins at the edge of the screen. */
const EDGE = 24;

/** One way to swipe: the words shown under the row while it moves, and what letting go does. */
interface Swipe { label: string; run: () => void }
interface Moved { px: number; way: 'forward' | 'back'; far: boolean }

/**
 * EASE P-21: a row of a list that a finger can push aside. `forward` is the way the person reads
 * (to the right in English, to the left in Hebrew), `back` the other way. It only adds a shorter way
 * to what the row's own buttons do, so a mouse, the keyboard and a screen reader lose nothing.
 */
export function SwipeRow({ forward, back, children, className = '', ...row }: { forward: Swipe; back: Swipe } & HTMLAttributes<HTMLDivElement>) {
  // what letting go will do is read from here: a quick swipe can end before the last movement is drawn
  const start = useRef<{ x: number; y: number; ours: boolean; moved?: Moved } | null>(null);
  const [moved, setMoved] = useState<Moved | null>(null);
  const stop = () => { start.current = null; setMoved(null); };

  const began = (e: TouchEvent<HTMLDivElement>) => {
    const { clientX: x, clientY: y } = e.touches[0];
    const own = (e.target as Element).closest('input, select, textarea');
    start.current = e.touches.length > 1 || own || x < EDGE || x > window.innerWidth - EDGE ? null : { x, y, ours: false };
  };
  const moving = (e: TouchEvent<HTMLDivElement>) => {
    const from = start.current;
    if (!from) return;
    if (e.touches.length > 1) return stop();
    const px = e.touches[0].clientX - from.x, down = Math.abs(e.touches[0].clientY - from.y);
    if (!from.ours) {
      if (Math.max(Math.abs(px), down) < STARTS_AT) return;
      // up or down is a scroll: this touch is not ours any more
      if (Math.abs(px) < down * 1.5) return stop();
      from.ours = true;
    }
    const reads = getComputedStyle(e.currentTarget).direction === 'rtl' ? -1 : 1;
    from.moved = { px, way: px * reads > 0 ? 'forward' : 'back', far: Math.abs(px) >= Math.min(ENOUGH, e.currentTarget.clientWidth / 3) };
    setMoved(from.moved);
  };
  const ended = () => {
    const last = start.current?.moved;
    stop();
    if (last?.far) (last.way === 'forward' ? forward : back).run();
  };

  return (
    <div className="relative overflow-hidden rounded-xl">
      {moved && (
        <div aria-hidden="true" className={`absolute inset-0 flex items-center px-4 text-sm font-semibold ${moved.way === 'forward' ? 'justify-start' : 'justify-end'} ${moved.far ? 'bg-[var(--brass)] text-[var(--on-brass)]' : 'bg-[var(--elevated)] text-[var(--text)]'}`}>
          {(moved.way === 'forward' ? forward : back).label}
        </div>
      )}
      <div {...row} onTouchStart={began} onTouchMove={moving} onTouchEnd={ended} onTouchCancel={stop}
        style={{ touchAction: 'pan-y', ...(moved ? { transform: `translateX(${moved.px}px)`, transition: 'none' } : {}) }}
        className={`relative ${moved ? 'bg-[var(--panel)]' : ''} ${className}`}>
        {children}
      </div>
    </div>
  );
}

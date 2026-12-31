/**
 * EASE P-12: a hint (`title`) shows on a phone too, where nothing hovers. A finger held on a button shows what it does, and
 * lifting it does nothing more; a tap on something that is no button shows its hint, or the whole of a text that was cut off.
 * One listener for every screen; loaded after the page is up.
 */
const HOLD_MS = 500;
const MOVED_PX = 10;
const SHOWN_MS = 6000;
const CONTROL = 'a[href], button, input, select, textarea, summary, label, [role="button"], [role="tab"], [role="option"], [role="menuitem"], [role="checkbox"], [role="switch"], [contenteditable="true"]';

const plain = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
/** A row that opens when it is tapped has no role of a button, but it shows a hand. */
const doesSomething = (target: Element) => target.closest(CONTROL) !== null || getComputedStyle(target).cursor === 'pointer';

/** What a finger on `target` should be told, and whether that place does something of its own when it is tapped. */
export function hintFor(target: Element): { text: string; anchor: HTMLElement; control: boolean } | null {
  const anchor = target.closest<HTMLElement>('[title]');
  const button = target.closest(CONTROL);
  // the title of a whole panel is not about the button in it
  if (!anchor || (button && button !== anchor && !button.contains(anchor))) return null;
  const text = plain(anchor.title);
  // a hint that only says what is written there already helps nobody, unless the text was cut off (fullTextOnHover.ts)
  if (!text || (text === plain(anchor.textContent) && !anchor.hasAttribute('data-full-text'))) return null;
  return { text, anchor, control: doesSomething(target) };
}

export function installTouchHints(page: Document = document): () => void {
  const view = page.defaultView ?? window;
  let bubble: HTMLElement | null = null;
  let hold: number | undefined;
  let start = { x: 0, y: 0 };
  let held = false;
  let closing: number | undefined;
  let touch = false;

  const hide = () => { view.clearTimeout(closing); bubble?.remove(); bubble = null; };
  const drop = () => { view.clearTimeout(hold); hold = undefined; };
  const show = (text: string, anchor: HTMLElement) => {
    hide();
    const box = page.createElement('div');
    // screen readers already read the title of the element itself
    box.setAttribute('aria-hidden', 'true');
    box.dir = 'auto';
    box.className = 'touch-hint';
    box.textContent = text;
    page.body.appendChild(box);
    const at = anchor.getBoundingClientRect(), size = box.getBoundingClientRect();
    const left = Math.min(Math.max(8, at.left + at.width / 2 - size.width / 2), Math.max(8, view.innerWidth - size.width - 8));
    const above = at.top - size.height - 8;
    box.style.left = `${left}px`;
    box.style.top = `${above >= 8 ? above : Math.min(at.bottom + 8, view.innerHeight - size.height - 8)}px`;
    bubble = box;
    closing = view.setTimeout(hide, SHOWN_MS);
  };

  const down = (event: PointerEvent) => {
    hide(); drop(); held = false;
    touch = event.pointerType === 'touch';
    const hint = touch && event.isPrimary && event.target instanceof Element ? hintFor(event.target) : null;
    // a link held down opens the phone's own menu
    if (!hint?.control || hint.anchor.closest('a[href]')) return;
    start = { x: event.clientX, y: event.clientY };
    hold = view.setTimeout(() => { held = true; show(hint.text, hint.anchor); }, HOLD_MS);
  };
  const move = (event: PointerEvent) => {
    if ((hold === undefined && !held) || Math.hypot(event.clientX - start.x, event.clientY - start.y) <= MOVED_PX) return;
    drop();
    // the button is being dragged to another place
    if (held) { held = false; hide(); }
  };
  // some phones send no click after a long touch: the next one, from a keyboard perhaps, is meant
  const up = () => { drop(); if (held) view.setTimeout(() => { held = false; }, 300); };
  const click = (event: MouseEvent) => {
    if (held) { // the finger asked what the button does, not to do it
      held = false;
      event.preventDefault(); event.stopImmediatePropagation();
      return;
    }
    if (!touch || !(event.target instanceof Element)) return;
    const hint = hintFor(event.target);
    if (hint && !hint.control) show(hint.text, hint.anchor);
  };
  const menu = (event: Event) => { if (held) event.preventDefault(); };

  page.addEventListener('pointerdown', down, true);
  page.addEventListener('pointermove', move, true);
  page.addEventListener('pointerup', up, true);
  page.addEventListener('pointercancel', drop, true);
  page.addEventListener('click', click, true);
  page.addEventListener('contextmenu', menu, true);
  page.addEventListener('scroll', hide, true);
  return () => {
    hide(); drop();
    page.removeEventListener('pointerdown', down, true);
    page.removeEventListener('pointermove', move, true);
    page.removeEventListener('pointerup', up, true);
    page.removeEventListener('pointercancel', drop, true);
    page.removeEventListener('click', click, true);
    page.removeEventListener('contextmenu', menu, true);
    page.removeEventListener('scroll', hide, true);
  };
}

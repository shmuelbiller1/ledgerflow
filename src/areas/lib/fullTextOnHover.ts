/**
 * P2-54: a name that does not fit is cut with "…"; pointing at it (or reaching it by keyboard) shows all of it. One
 * listener for every screen, so no list has to remember to add it. A title that a screen wrote itself is left alone.
 */
const MARK = 'data-full-text';

function cutText(from: EventTarget | null): HTMLElement | null {
  let element = from instanceof HTMLElement ? from : null;
  for (let steps = 0; element && steps < 4; steps += 1, element = element.parentElement) {
    if (element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).textOverflow === 'ellipsis') return element;
    if (element.scrollHeight > element.clientHeight + 1 && Number(getComputedStyle(element).webkitLineClamp) > 0) return element;
  }
  return null;
}

function showAll(event: Event): void {
  const element = cutText(event.target);
  if (!element) return;
  const ours = element.hasAttribute(MARK);
  if (!ours && (element.closest('[title]') || element.querySelector('[title]'))) return;
  const text = (element.textContent || '').trim();
  if (!text || element.title === text) return;
  element.title = text;
  element.setAttribute(MARK, '');
}

export function installFullTextOnHover(target: Document = document): void {
  target.addEventListener('pointerover', showAll, { passive: true });
  target.addEventListener('focusin', showAll);
}

/**
 * Two things a browser does to a number box that change an amount without a word (P2-23):
 * - turning the mouse wheel over the box you just typed in counts it up or down (100 becomes 99.99);
 * - a pasted "1.250,00" is read as 1.25 (Chrome) or thrown away (Firefox, Safari, also "1,250.00").
 * One guard at the page's root covers every number box there is.
 */

const NUMBER = /^-?(\d+(\.\d+)?|\.\d+)$/;

/**
 * An amount as a statement or a spreadsheet writes it, as plain digits: "$1,250.00", "1.250,00", "1 250,5", "(12.00)".
 * Null when it is not one amount, or could be two: "1.250" stays with the browser.
 */
export function pastedNumber(text: string): string | null {
  const raw = text.replace(/[\s\u200e\u200f\u202a-\u202e\u2066-\u2069']/g, '').replace(/\u2212/g, '-');
  const bare = raw.replace(/^[A-Z]{3}|[A-Z]{3}$/g, '').replace(/\p{Sc}/gu, '');
  const negative = /^\(.+\)$/.test(bare) || /^-|-$/.test(bare);
  const digits = bare.replace(/^\((.+)\)$/, '$1').replace(/^-|-$/, '').replace(/^[A-Z]{3}|[A-Z]{3}$/g, '');
  if (!/^\d[\d.,]*$/.test(digits)) return null;
  const point = digits.lastIndexOf('.');
  const comma = digits.lastIndexOf(',');
  let plain: string | null = null;
  if (/^\d{1,3}(,\d{2,3})*,\d{3}(\.\d+)?$/.test(digits)) plain = digits.replaceAll(',', '');
  else if (/^\d{1,3}(\.\d{3})+,\d+$/.test(digits) || (point < 0 && /^\d+,\d{1,2}$/.test(digits))) plain = digits.replaceAll('.', '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3}){2,}$/.test(digits)) plain = digits.replaceAll('.', '');
  else if (comma < 0 && /^\d+(\.\d+)?$/.test(digits)) plain = digits;
  return plain === null ? null : `${negative ? '-' : ''}${plain}`;
}

export const numberBox = (target: EventTarget | null): HTMLInputElement | null =>
  target instanceof HTMLInputElement && target.type === 'number' && !target.readOnly && !target.disabled ? target : null;

export const setValue = (box: HTMLInputElement, value: string) =>
  // React reads the value the browser's own setter leaves
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, value);
export const tell = (box: HTMLInputElement) => box.dispatchEvent(new window.Event('input', { bubbles: true }));

export function guardNumberFields(page: Document = document): () => void {
  // the page scrolls as the person meant; the box keeps what was typed
  const onWheel = (event: Event) => {
    const box = numberBox(event.target);
    if (box === page.activeElement) box?.blur();
  };
  const onPaste = (event: ClipboardEvent) => {
    const box = numberBox(event.target);
    const text = event.clipboardData?.getData('text') ?? '';
    if (!box || NUMBER.test(text.trim())) return;
    const plain = pastedNumber(text);
    // something with digits that is no single amount is not turned into another number
    if (plain === null && !/\d/.test(text)) return;
    event.preventDefault();
    if (plain === null) return;
    setValue(box, plain);
    tell(box);
  };
  page.addEventListener('wheel', onWheel, { capture: true, passive: true });
  page.addEventListener('paste', onPaste, true);
  return () => {
    page.removeEventListener('wheel', onWheel, true);
    page.removeEventListener('paste', onPaste, true);
  };
}

/**
 * What a browser does to a number box that changes an amount without a word (P2-23), and what it refuses (P-1):
 * - turning the mouse wheel over the box you just typed in counts it up or down (100 becomes 99.99);
 * - a pasted "1.250,00" is read as 1.25 (Chrome) or thrown away (Firefox, Safari, also "1,250.00").
 * - "1200/12" cannot be typed at all: a sum is worked out when the box is left or Enter is pressed (Escape forgets it).
 * One guard at the page's root covers every number box there is.
 */
import { decimalText, sumAnswer } from './amountExpression';
import { currencyDigits } from './currencyMinorUnits';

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

const numberBox = (target: EventTarget | null): HTMLInputElement | null =>
  target instanceof HTMLInputElement && target.type === 'number' && !target.readOnly && !target.disabled ? target : null;

/** How many decimals the box takes: its step says so; without one, enough to see that the answer isn't whole. */
const decimalsOf = (box: HTMLInputElement): number => {
  const step = box.getAttribute('step');
  return step && Number(step) > 0 ? (step.split('.')[1] ?? '').length : 4;
};
const setValue = (box: HTMLInputElement, value: string) =>
  // React reads the value the browser's own setter leaves
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, value);
const tell = (box: HTMLInputElement) => box.dispatchEvent(new window.Event('input', { bubbles: true }));

/** P-1: a sum in a money box, in the currency's minor units; null when it is none, or not finished. */
export const sumCents = (text: string, currency?: string | null): number | null => sumAnswer(text, currencyDigits(currency), pastedNumber);

/** Sums in number boxes. The form hears only of the answer; until then it keeps the first number, as it was typed. */
function guardSums(page: Document): () => void {
  let summing: { box: HTMLInputElement; before: string } | null = null;
  // a + or - only begins a sum right after a digit: over a selected amount it begins a new one
  let afterDigit: HTMLInputElement | null = null;

  const finish = (keep: boolean) => {
    if (!summing) return;
    const { box, before } = summing;
    const digits = decimalsOf(box);
    const answer = keep ? sumAnswer(box.value, digits, pastedNumber) : null;
    summing = null;
    box.type = 'number';
    setValue(box, answer === null ? before : decimalText(answer, digits));
    if (answer !== null) tell(box);
  };
  const onKey = (event: KeyboardEvent) => {
    if (summing && event.target === summing.box) {
      if (event.key === 'Enter' || event.key === 'Escape') {
        // the first Enter shows the answer, the next one is the form's
        event.preventDefault();
        event.stopImmediatePropagation();
        finish(event.key === 'Enter');
      }
      return;
    }
    const box = numberBox(event.target);
    const typedDigit = box !== null && afterDigit === box;
    afterDigit = box && /^[\d.,]$/.test(event.key) ? box : null;
    if (!box || event.ctrlKey || event.metaKey || event.altKey || !box.value) return;
    if (!/^[*/×÷]$/.test(event.key) && !(typedDigit && /^[-+]$/.test(event.key))) return;
    event.preventDefault();
    summing = { box, before: box.value };
    box.type = 'text';
    setValue(box, `${summing.before}${event.key}`);
    box.setSelectionRange(box.value.length, box.value.length);
  };
  const onInput = (event: Event) => { if (summing && event.target === summing.box) event.stopImmediatePropagation(); };
  const onLeave = (event: Event) => { afterDigit = null; if (summing && event.target === summing.box) finish(true); };
  const onPointer = () => { afterDigit = null; };
  page.addEventListener('keydown', onKey, true);
  page.addEventListener('input', onInput, true);
  page.addEventListener('change', onInput, true); // sent before the box is left
  page.addEventListener('focusout', onLeave, true);
  page.addEventListener('pointerdown', onPointer, true);
  return () => {
    page.removeEventListener('keydown', onKey, true);
    page.removeEventListener('input', onInput, true);
    page.removeEventListener('change', onInput, true);
    page.removeEventListener('focusout', onLeave, true);
    page.removeEventListener('pointerdown', onPointer, true);
  };
}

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
  const stopSums = guardSums(page);
  page.addEventListener('wheel', onWheel, { capture: true, passive: true });
  page.addEventListener('paste', onPaste, true);
  return () => {
    stopSums();
    page.removeEventListener('wheel', onWheel, true);
    page.removeEventListener('paste', onPaste, true);
  };
}

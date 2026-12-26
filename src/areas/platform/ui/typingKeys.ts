/**
 * Keys for people who type all day, on every screen without a change to the screens (EASE P-1, P-5, P-6). Loaded after the page is up:
 * - "1200/12" in an amount box is worked out when the box is left or Enter is pressed (Escape forgets it);
 * - in a date box, T is today in the books' time zone, + and - go a day on or back, M and H to the start and end of the month;
 * - Ctrl/⌘+Enter in a dialog presses its save button, as a click would: a button that is off, or a choice between two, stays the person's.
 */
import { addDaysYMD, workspaceToday } from '../../../lib/calendarDate';
import { decimalText, isSum, sumAnswer } from '../../../lib/amountExpression';
import { localeWritesDecimalComma } from '../../../lib/moneyFormat';
import { numberBox, pastedNumber, setValue, tell } from '../../../lib/numberFields';
import { monthEnd } from '../../../lib/periodLock';

/** The date a key gives, or null when the key means nothing here. Letters go by their place on the keyboard: it works in Hebrew too. */
export function dateForKey(key: { key: string; code: string }, value: string, today: string): string | null {
  const from = value || today;
  if (key.code === 'KeyT') return today;
  if (key.key === '+' || key.key === '=') return addDaysYMD(from, 1);
  if (key.key === '-') return addDaysYMD(from, -1);
  if (key.code === 'KeyM') return `${from.slice(0, 7)}-01`;
  if (key.code === 'KeyH') return monthEnd(from.slice(0, 7));
  return null;
}

const withModifier = (event: KeyboardEvent) => event.ctrlKey || event.metaKey || event.altKey;
const shown = (element: HTMLElement) => element.closest('[hidden], [aria-hidden="true"], [inert]') === null;

/** The filled button of a dialog: the shared class, or the same look written out; a chosen tab or switch isn't one. */
const isMain = (button: HTMLButtonElement) =>
  (button.classList.contains('btn-primary') || button.classList.contains('bg-[var(--contrast-bg)]') || button.classList.contains('bg-[var(--brass)]'))
  && !['aria-pressed', 'aria-selected', 'aria-checked'].some(state => button.hasAttribute(state));

/** The one button that saves what the field belongs to: its form's own, else the dialog's only main button. */
export function saveButtonOf(field: Element): HTMLButtonElement | null {
  const dialog = field.closest('[role="dialog"], [role="alertdialog"], dialog');
  if (!dialog) return null;
  const form = field.closest('form');
  const buttons = [...dialog.querySelectorAll<HTMLButtonElement>('button')].filter(shown);
  const ofForm = form ? buttons.filter(button => button.form === form && button.type === 'submit') : [];
  const main = ofForm.length ? ofForm : buttons.filter(isMain);
  return main.length === 1 && !main[0].disabled && main[0].getAttribute('aria-disabled') !== 'true' ? main[0] : null;
}

/** How many decimals the box takes: its step says so. A box that takes any keeps ten (a small exchange rate), fewer when the answer is too large for them. */
const decimalsOf = (box: HTMLInputElement): readonly number[] => {
  const step = box.getAttribute('step');
  return step && Number(step) > 0 ? [(step.split('.')[1] ?? '').length] : [10, 6, 3, 0];
};
/** A number box takes any count of decimals, so where the comma is the decimal mark a single one is that. */
const boxNumber = (part: string): string | null =>
  (/^\d+,\d+$/.test(part) && localeWritesDecimalComma() ? part.replace(',', '.') : pastedNumber(part.startsWith('.') ? `0${part}` : part));

/** A small rate is shown as "1e-7"; a sum reads plain digits. */
const plainDigits = (value: string): string =>
  (/e/i.test(value) ? Number(value).toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 20 }) : value);

/** Sums in number boxes. The form hears only of the answer; until then it keeps the first number, as it was typed. */
function guardSums(page: Document): () => void {
  let summing: { box: HTMLInputElement; before: string } | null = null;
  // a + or - only begins a sum right after a digit: over a selected amount it begins a new one
  let afterDigit: HTMLInputElement | null = null;

  // the shared money box works out its own sum; here it only learns to forget it, before Escape reaches the dialog
  let money: { box: HTMLInputElement; before: string } | null = null;
  const moneyKey = (event: KeyboardEvent, box: HTMLInputElement) => {
    const inSum = isSum(`${box.value}1`);
    if (event.key === 'Escape' && inSum && money?.box === box) {
      event.preventDefault();
      event.stopImmediatePropagation();
      setValue(box, money.before);
      tell(box);
    } else if (!inSum && /^[-+*/×÷]$/.test(event.key)) money = { box, before: box.value };
  };

  const finish = (keep: boolean) => {
    if (!summing) return;
    const { box, before } = summing;
    const written = box.value;
    const decimals = decimalsOf(box);
    let answer: string | null = null;
    for (const digits of keep ? decimals : []) {
      const sum = answer === null ? sumAnswer(written, digits, boxNumber) : null;
      if (sum !== null) answer = decimalText(sum, digits);
    }
    // a rate has no fixed count of decimals to fill up
    if (decimals.length > 1) while (answer?.includes('.') && answer.endsWith('0')) answer = answer.slice(0, -1);
    summing = null;
    box.type = 'number';
    setValue(box, answer ?? before);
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
    if (event.target instanceof HTMLInputElement && event.target.dataset.moneyInput !== undefined) return moneyKey(event, event.target);
    const box = numberBox(event.target);
    if (event.key === 'Shift') return; // on many keyboards the + needs it
    const typedDigit = box !== null && afterDigit === box;
    afterDigit = box && /^[\d.,]$/.test(event.key) ? box : null;
    if (!box || event.ctrlKey || event.metaKey || event.altKey || !box.value) return;
    if (!/^[*/×÷]$/.test(event.key) && !(typedDigit && /^[-+]$/.test(event.key))) return;
    event.preventDefault();
    summing = { box, before: box.value };
    box.type = 'text';
    setValue(box, `${plainDigits(summing.before)}${event.key}`);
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

export function installTypingKeys(page: Document = document): () => void {
  // while a date is typed ("12-31-2026") the minus only moves on to the next part, as the browser does it
  let typing: EventTarget | null = null;

  const onKey = (event: KeyboardEvent) => {
    const field = event.target;
    if (!(field instanceof HTMLElement)) return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.repeat) {
      // a screen with its own Ctrl+Enter answers first, whoever listens where
      window.setTimeout(() => {
        if (event.defaultPrevented || !saveButtonOf(field)) return;
        field.blur(); // a sum or a date still being typed is finished first
        window.setTimeout(() => {
          saveButtonOf(field)?.click();
          if (field.isConnected && page.activeElement === page.body) field.focus();
        }, 0);
      }, 0);
      return;
    }
    if (!(field instanceof HTMLInputElement) || field.type !== 'date' || field.readOnly || field.disabled || withModifier(event)) return;
    const midDate = typing === field;
    typing = /^\d$/.test(event.key) ? field : null;
    if (midDate && !/^Key/.test(event.code)) return;
    const date = dateForKey(event, field.value, workspaceToday());
    if (date === null) return;
    event.preventDefault();
    if ((field.min && date < field.min) || (field.max && date > field.max) || date === field.value) return;
    setValue(field, date);
    tell(field);
    field.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  const stopSums = guardSums(page);
  page.addEventListener('keydown', onKey);
  return () => { stopSums(); page.removeEventListener('keydown', onKey); };
}

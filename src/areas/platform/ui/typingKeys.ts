/**
 * Keys for people who type all day, on every screen without a change to the screens (EASE P-5, P-6):
 * - in a date box, T is today in the books' time zone, + and - go a day on or back, M and H to the start and end of the month;
 * - Ctrl/⌘+Enter in a dialog presses its save button, as a click would: a button that is off, or a choice between two, stays the person's.
 */
import { addDaysYMD, workspaceToday } from '../../../lib/calendarDate';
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
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, date);
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
    field.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  page.addEventListener('keydown', onKey);
  return () => page.removeEventListener('keydown', onKey);
}

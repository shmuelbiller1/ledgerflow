/**
 * One keyboard-first suggestion list for every typed field that offers choices (`<input list>` + `<datalist>`).
 *
 * The browser's own datalist popup works with a mouse, but from the keyboard it is weak: nothing is highlighted
 * while you type, Tab keeps only what you typed, and each browser draws and filters it differently. The owner asked
 * (8 Dec) that someone can work through the whole app without a mouse, "with Tab the first, the rest with the
 * arrows". So, for every such field on every screen, with no change to the screens themselves:
 *
 * - typing opens the list of matching choices, and a choice that starts with what was typed is highlighted;
 * - Tab or Enter takes the highlighted choice (Tab then moves on, as usual);
 * - ArrowDown / ArrowUp move through the choices (ArrowDown also opens the list on an empty field);
 * - Escape closes the list and keeps what was typed, without closing the dialog around the field;
 * - a click on a choice takes it too.
 *
 * It works on the DOM, not inside React, so the 29 screens that use `<datalist>` keep their markup and their tests.
 * While a field has focus its `list` attribute is lifted (so the browser's popup does not open over this one) and put
 * back when focus leaves. The value is written the way a person typing would write it (the native value setter and
 * an `input` event), so each screen's own `onChange` runs as before.
 *
 * Best first (KBD-2): a screen marks the app's guess with `<option data-suggested>`; it is listed first and labelled
 * "suggested". Next come the choices this person picked in the same kind of field earlier in this session (most recent
 * first; kept in memory only, never in browser storage), then the rest in the order the screen gave them (screens order them by use, see
 * suggestionRanking.ts).
 *
 * Screen readers get the ARIA combobox pattern: role="combobox", aria-expanded, aria-controls and
 * aria-activedescendant on the field, and a role="listbox" of role="option" items.
 */

const MAX_SHOWN = 50;
const LIST_ATTR = 'data-suggest-list';

export interface SuggestChoice {
  value: string;
  label: string;
  /** The app's guess for this field (`<option data-suggested>`). */
  suggested?: boolean;
}

const PICKS_PER_FIELD = 8;
const PICK_FIELDS = 200;

/**
 * Earlier picks, per kind of field, for this page session only. They are not written to browser storage: they can
 * hold customer and payee names, and browser storage is kept to UI preferences (DEF-082).
 */
const sessionPicks = new Map<string, string[]>();

/** One memory per kind of field: React ids and row numbers are dropped, so every line's account list shares one. */
export function pickFieldKey(listId: string): string {
  return listId.replace(/[:«»]r[0-9a-z]*[:«»]/gi, '').replace(/\d+/g, '#');
}

function earlierPicks(listId: string): string[] {
  return sessionPicks.get(pickFieldKey(listId)) ?? [];
}

function rememberPick(listId: string, value: string): void {
  const key = pickFieldKey(listId);
  const list = (sessionPicks.get(key) ?? []).filter(v => v !== value);
  sessionPicks.delete(key);
  sessionPicks.set(key, [value, ...list].slice(0, PICKS_PER_FIELD));
  while (sessionPicks.size > PICK_FIELDS) sessionPicks.delete(sessionPicks.keys().next().value as string);
}

/** Forgets earlier picks (tests, and signing out is a full reload anyway). */
export function forgetPicks(): void {
  sessionPicks.clear();
}

/** Best first: the app's guess, then earlier picks in this kind of field (latest first), then the screen's order. */
export function orderChoices(choices: SuggestChoice[], earlierPicks: readonly string[] = []): SuggestChoice[] {
  const pickRank = new Map(earlierPicks.map((v, i) => [v, i]));
  const rank = (c: SuggestChoice) => (c.suggested ? -1 : pickRank.get(c.value) ?? Number.MAX_SAFE_INTEGER);
  return choices.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map(x => x.c);
}

/** The choices that match what was typed: the ones that start with it first, then the ones that contain it. */
export function matchSuggestions(choices: SuggestChoice[], typed: string): SuggestChoice[] {
  const q = typed.trim().toLocaleLowerCase();
  if (!q) return choices.slice(0, MAX_SHOWN);
  const starts: SuggestChoice[] = [];
  const contains: SuggestChoice[] = [];
  for (const c of choices) {
    const v = c.value.toLocaleLowerCase();
    const l = c.label.toLocaleLowerCase();
    if (v.startsWith(q) || l.startsWith(q)) starts.push(c);
    else if (v.includes(q) || l.includes(q)) contains.push(c);
  }
  return [...starts, ...contains].slice(0, MAX_SHOWN);
}

/** Whether the first match is one that Tab may take: it starts with what was typed and is not already the value. */
export function firstMatchIsOffered(matches: SuggestChoice[], typed: string): boolean {
  const q = typed.trim().toLocaleLowerCase();
  const first = matches[0];
  if (!q || !first) return false;
  return first.value.toLocaleLowerCase().startsWith(q) || first.label.toLocaleLowerCase().startsWith(q);
}

function choicesOf(doc: Document, listId: string): SuggestChoice[] {
  const list = doc.getElementById(listId);
  if (!list) return [];
  const seen = new Set<string>();
  const out: SuggestChoice[] = [];
  for (const opt of Array.from(list.querySelectorAll('option'))) {
    if (opt.disabled) continue;
    const value = opt.value;
    if (!value || seen.has(value)) continue;
    seen.add(value);
    const suggested = opt.hasAttribute('data-suggested') && opt.getAttribute('data-suggested') !== 'false';
    out.push({ value, label: (opt.getAttribute('label') || opt.textContent || '').trim() || value, ...(suggested ? { suggested } : {}) });
  }
  return orderChoices(out, earlierPicks(listId));
}

function setValueAsTyped(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set;
  if (setter) setter.call(input, value);
  else input.value = value;
  const EventCtor = input.ownerDocument.defaultView?.Event ?? Event;
  input.dispatchEvent(new EventCtor('input', { bubbles: true }));
  input.dispatchEvent(new EventCtor('change', { bubbles: true }));
}

const SUGGESTED: Readonly<Record<string, string>> = { he: 'מוצע', es: 'sugerido' };

let installed = 0;

/** Starts the suggestion list for the whole page. Returns a function that stops it (tests). */
export function installKeyboardSuggest(doc: Document = document): () => void {
  const win = doc.defaultView;
  if (!win) return () => undefined;
  const popupId = `kbd-suggest-${++installed}`;
  let field: HTMLInputElement | null = null;
  let popup: HTMLUListElement | null = null;
  let matches: SuggestChoice[] = [];
  let active = -1;
  let writing = false;

  const listIdOf = (input: HTMLInputElement): string => {
    const attr = input.getAttribute('list');
    if (attr) {
      // a re-render can put `list` back (or point it at another list) while the field has focus
      input.setAttribute(LIST_ATTR, attr);
      input.removeAttribute('list');
    }
    return input.getAttribute(LIST_ATTR) || '';
  };

  const ensurePopup = (): HTMLUListElement => {
    if (popup && popup.isConnected) return popup;
    popup = doc.createElement('ul');
    popup.id = popupId;
    popup.setAttribute('role', 'listbox');
    popup.setAttribute('dir', 'auto');
    popup.dataset.keyboardSuggest = '';
    Object.assign(popup.style, {
      position: 'fixed', zIndex: '2147483000', margin: '0', padding: '4px 0', listStyle: 'none',
      maxHeight: '16rem', overflowY: 'auto', background: 'var(--surface, #fff)', color: 'var(--text, #111)',
      border: '1px solid var(--line, #ccc)', borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,.18)',
      fontSize: '0.875rem', display: 'none',
    } satisfies Partial<CSSStyleDeclaration>);
    // keep focus in the field when a choice is clicked
    popup.addEventListener('mousedown', e => e.preventDefault());
    popup.addEventListener('click', e => {
      const li = (e.target as Element | null)?.closest('[data-index]');
      if (li) choose(Number(li.getAttribute('data-index')));
    });
    doc.body.appendChild(popup);
    return popup;
  };

  const place = () => {
    if (!field || !popup || popup.style.display === 'none') return;
    const r = field.getBoundingClientRect();
    popup.style.top = `${Math.round(r.bottom + 2)}px`;
    popup.style.minWidth = `${Math.max(160, Math.round(r.width))}px`;
    if (win.getComputedStyle(field).direction === 'rtl') {
      popup.style.left = '';
      popup.style.right = `${Math.round(win.innerWidth - r.right)}px`;
    } else {
      popup.style.right = '';
      popup.style.left = `${Math.round(r.left)}px`;
    }
  };

  const paint = () => {
    const ul = ensurePopup();
    ul.replaceChildren();
    matches.forEach((m, i) => {
      const li = doc.createElement('li');
      li.id = `${popupId}-${i}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === active));
      li.dataset.index = String(i);
      li.style.padding = '6px 12px';
      li.style.cursor = 'pointer';
      if (i === active) {
        li.style.background = 'var(--brass-soft, rgba(99,102,241,.15))';
        li.style.fontWeight = '600';
      }
      li.textContent = m.label;
      // the value beside its label, unless the label already says it ("Mug · $7.00")
      if (!m.label.includes(m.value)) {
        const extra = doc.createElement('span');
        extra.textContent = ` · ${m.value}`;
        extra.style.opacity = '0.65';
        li.appendChild(extra);
      }
      if (m.suggested) {
        const tag = doc.createElement('span');
        tag.textContent = ` · ${SUGGESTED[(doc.documentElement.lang || '').slice(0, 2).toLowerCase()] ?? 'suggested'}`;
        tag.style.opacity = '0.65';
        tag.style.fontStyle = 'italic';
        li.appendChild(tag);
      }
      ul.appendChild(li);
    });
    if (field) {
      if (active >= 0) field.setAttribute('aria-activedescendant', `${popupId}-${active}`);
      else field.removeAttribute('aria-activedescendant');
    }
    ul.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: 'nearest' });
  };

  const isOpen = () => Boolean(popup && popup.style.display !== 'none');

  const open = (highlight: number) => {
    if (!field) return;
    const id = listIdOf(field);
    matches = id ? matchSuggestions(choicesOf(doc, id), field.value) : [];
    if (matches.length === 0) return close();
    active = highlight >= 0 ? Math.min(highlight, matches.length - 1) : -1;
    ensurePopup().style.display = 'block';
    field.setAttribute('aria-expanded', 'true');
    paint();
    place();
  };

  function close() {
    matches = [];
    active = -1;
    if (popup) {
      popup.style.display = 'none';
      popup.replaceChildren();
    }
    if (field) {
      field.setAttribute('aria-expanded', 'false');
      field.removeAttribute('aria-activedescendant');
    }
  }

  function choose(index: number) {
    const input = field;
    const pick = matches[index];
    close();
    if (input && pick) {
      const id = input.getAttribute(LIST_ATTR) || input.getAttribute('list') || '';
      if (id) rememberPick(id, pick.value);
    }
    if (!input || !pick || input.value === pick.value) return;
    writing = true;
    try {
      setValueAsTyped(input, pick.value);
    } finally {
      writing = false;
    }
  }

  const adopt = (input: HTMLInputElement) => {
    if (field === input) return;
    release();
    field = input;
    listIdOf(input);
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-controls', popupId);
    if (!input.hasAttribute('autocomplete')) {
      input.setAttribute('autocomplete', 'off');
      input.dataset.suggestAutocomplete = '';
    }
  };

  function release() {
    const input = field;
    close();
    field = null;
    if (!input) return;
    const id = input.getAttribute(LIST_ATTR);
    if (id && !input.hasAttribute('list')) input.setAttribute('list', id);
    input.removeAttribute(LIST_ATTR);
    input.removeAttribute('role');
    input.removeAttribute('aria-autocomplete');
    input.removeAttribute('aria-expanded');
    input.removeAttribute('aria-controls');
    if (input.dataset.suggestAutocomplete !== undefined) {
      input.removeAttribute('autocomplete');
      delete input.dataset.suggestAutocomplete;
    }
  }

  const suggestible = (t: EventTarget | null): t is HTMLInputElement =>
    t instanceof win.HTMLInputElement && (t.hasAttribute('list') || t.hasAttribute(LIST_ATTR)) && !t.readOnly && !t.disabled;

  const onFocusIn = (e: FocusEvent) => {
    if (suggestible(e.target)) adopt(e.target);
    else if (field && e.target !== field) release();
  };

  const onFocusOut = (e: FocusEvent) => {
    if (e.target === field) release();
  };

  const onInput = (e: Event) => {
    if (writing || e.target !== field || !field) return;
    if (!field.value.trim()) return close();
    // highlight the first choice only when it starts with what was typed: Tab must not swap a new name for a
    // choice that merely contains it
    const id = listIdOf(field);
    const found = id ? matchSuggestions(choicesOf(doc, id), field.value) : [];
    open(firstMatchIsOffered(found, field.value) ? 0 : -1);
  };

  const stop = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!field || e.target !== field || e.isComposing) return;
    const openNow = isOpen();
    switch (e.key) {
      case 'ArrowDown':
        if (e.altKey && openNow) return;
        stop(e);
        if (!openNow) open(0);
        else { active = (active + 1) % matches.length; paint(); }
        return;
      case 'ArrowUp':
        if (!openNow) return;
        stop(e);
        active = active <= 0 ? matches.length - 1 : active - 1;
        paint();
        return;
      case 'Enter':
        if (!openNow) return;
        if (active >= 0) { stop(e); choose(active); }
        else close();
        return;
      case 'Tab':
        if (!openNow) return;
        if (active >= 0 && !e.shiftKey) choose(active); // focus still moves on: no preventDefault
        else close();
        return;
      case 'Escape':
        if (!openNow) return;
        stop(e); // the list closes, not the dialog around the field
        close();
        return;
      default:
    }
  };

  const onReflow = () => place();

  // capture on the window: before a dialog's own Escape handler and a form's Enter handler
  win.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('focusin', onFocusIn);
  doc.addEventListener('focusout', onFocusOut);
  doc.addEventListener('input', onInput, true);
  win.addEventListener('resize', onReflow);
  win.addEventListener('scroll', onReflow, true);

  const active0 = doc.activeElement;
  if (suggestible(active0)) adopt(active0);

  return () => {
    release();
    win.removeEventListener('keydown', onKeyDown, true);
    doc.removeEventListener('focusin', onFocusIn);
    doc.removeEventListener('focusout', onFocusOut);
    doc.removeEventListener('input', onInput, true);
    win.removeEventListener('resize', onReflow);
    win.removeEventListener('scroll', onReflow, true);
    popup?.remove();
    popup = null;
  };
}

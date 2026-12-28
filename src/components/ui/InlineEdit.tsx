import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { Loader2, Pencil } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { inlineEditText, parseInlineValue, sameInlineValue, type InlineKind } from '../../lib/inlineEdit';
import { useAuthStore } from '../../stores/useAuthStore';
import { uiWords } from '../../locales/areas/ui';
import { useArea } from '../../locales/useArea';

export type InlineEditStatus =
  | { state: 'idle' }
  | { state: 'editing' }
  | { state: 'saving' }
  | { state: 'refused'; message: string };

export interface InlineEditProps {
  /** The stored value (money in cents). */
  value: unknown;
  /** Field/context for the accessible name; the displayed value is added automatically. */
  label: string;
  /** Saves the new value (money: integer cents; number: number; else text). Throw to refuse. */
  onSave: (next: string | number) => Promise<unknown> | unknown;
  kind?: InlineKind;
  options?: Array<{ value: string; label: string }>;
  /**
   * I-23: values offered while typing (see suggestionsFrom). A function gets what is typed so far, for a field
   * whose options depend on it (a comma-separated list completes its last item and keeps the others).
   */
  suggestions?: string[] | ((draft: string) => string[]);
  /** Shown when empty, e.g. "Add email". */
  placeholder?: string;
  /** False: plain text (viewers). */
  canEdit?: boolean;
  /** Called when editing starts, so a caller can keep the copy it showed before a later live change. */
  onEditStart?: () => void;
  /** Tells a caller whether this field still has an edit waiting, saving, or refused. */
  onEditStateChange?: (status: InlineEditStatus) => void;
  /** How the value is shown when not editing. */
  display?: React.ReactNode;
  /** Return a message to refuse a value before saving. */
  validate?: (next: string | number) => string | null;
  className?: string;
  inputClassName?: string;
  /** False when the caller shows its own retry after a failed save (the box then just closes). */
  reopenOnFailure?: boolean;
  /** MU-01: money is read and shown in this currency's minor units; the books' currency when not given. */
  currency?: string | null;
}

/**
 * Edit in place (I-22, owner's rule): the value is shown as text; click it (or Tab to it and press
 * Enter) and type. Enter or leaving the field saves, Esc cancels; Ctrl/⌘+Enter saves a long text.
 * Suggestions from the workspace's own data appear while typing (I-23).
 */
export default function InlineEdit({
  value, label, onSave, kind = 'text', options, suggestions, placeholder, canEdit = true, onEditStart, onEditStateChange, display, validate, className, inputClassName, reopenOnFailure = true, currency,
}: InlineEditProps) {
  const t = useArea(uiWords);
  const listId = useId();
  const bookCurrency = useAuthStore(s => s.getCurrentWorkspace()?.currency);
  const moneyCurrency = currency || bookCurrency || undefined;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const done = useRef(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  useLayoutEffect(() => {
    if (!editing && !saving && returnFocus.current) {
      returnFocus.current = false;
      const active = document.activeElement;
      const dialog = active instanceof Element
        ? active.closest('[role="dialog"], [role="alertdialog"]')
        : null;
      // A dialog opened by the save owns the focus now; do not pull it back behind the dialog.
      if (dialog && !dialog.contains(editButton.current)) return;
      // The person already moved to another field or control; do not take focus from it.
      if (active instanceof HTMLElement && active !== document.body && active !== editButton.current) return;
      editButton.current?.focus();
    }
  }, [editing, saving]);

  const shown = display ?? (value === null || value === undefined || value === '' ? null : String(value));
  if (!canEdit) return <span className={className}>{shown ?? <span className="text-[var(--faint)]">—</span>}</span>;

  const report = (status: InlineEditStatus) => onEditStateChange?.(status);

  const start = () => {
    if (saving) return; // the last value is still being saved
    onEditStart?.();
    done.current = false;
    setDraft(inlineEditText(kind, value, moneyCurrency));
    setError('');
    setEditing(true);
    report({ state: 'editing' });
  };

  const finish = async (save: boolean) => {
    if (done.current) return;
    if (!save) { done.current = true; setEditing(false); report({ state: 'idle' }); return; }
    const parsed = parseInlineValue(kind, draft, moneyCurrency);
    // a refused value keeps the box open: the next leave must not jump focus back to the edit button
    if (parsed === null) {
      const message = kind === 'email' ? t('inlineEdit.enterEmailAddress') : kind === 'date' ? t('inlineEdit.enterDate') : t('inlineEdit.enterNumber');
      returnFocus.current = false; setError(message); report({ state: 'refused', message }); return;
    }
    if (sameInlineValue(kind, value, parsed, draft)) { done.current = true; setEditing(false); report({ state: 'idle' }); return; }
    const refused = validate?.(parsed);
    if (refused) { returnFocus.current = false; setError(refused); report({ state: 'refused', message: refused }); return; }
    done.current = true;
    setSaving(true);
    setEditing(false);
    report({ state: 'saving' });
    let failure: string | null = null;
    try {
      await onSave(parsed);
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    } finally {
      setSaving(false);
    }
    if (failure !== null) {
      toast.error(t('inlineEdit.notSaved', { label }), { description: failure });
      if (!reopenOnFailure) { report({ state: 'idle' }); return; }
      // what was typed isn't lost: the box opens again with it and the reason (Esc gives up)
      returnFocus.current = false;
      done.current = false;
      setError(failure);
      setEditing(true);
      report({ state: 'refused', message: failure });
    } else {
      report({ state: 'idle' });
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); returnFocus.current = true; void finish(false); }
    else if (e.key === 'Enter' && (kind !== 'textarea' || e.metaKey || e.ctrlKey)) { e.preventDefault(); returnFocus.current = true; void finish(true); }
  };

  if (editing) {
    const offered = (typeof suggestions === 'function' ? suggestions(draft) : suggestions) || [];
    const fieldClass = cn('w-full min-w-[6rem] px-2 py-1 text-sm bg-[var(--ink)] border border-[var(--brass-line)] rounded-md text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--focus)]', inputClassName);
    const common = {
      'aria-label': label,
      'aria-invalid': error ? true : undefined,
      autoFocus: true,
      value: draft,
      onKeyDown,
      onBlur: () => { void finish(true); },
      // clicks in the box stay here (rows that open the record on click don't react)
      onClick: (e: React.MouseEvent) => e.stopPropagation(),
    };
    return (
      <span className={cn('inline-flex flex-col gap-0.5 w-full', className)}>
        {kind === 'textarea' ? (
          <textarea className={cn('input-field', fieldClass)} {...common} rows={3} onChange={e => { setDraft(e.target.value); setError(''); }} />
        ) : kind === 'select' ? (
          <select className={cn('input-field', fieldClass)} {...common} onChange={e => { setDraft(e.target.value); setError(''); }}>
            {(options || []).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        ) : (
          <input className={cn('input-field', fieldClass)} {...common} type={kind === 'money' ? 'text' : kind === 'number' ? 'text' : kind} inputMode={kind === 'money' || kind === 'number' ? 'decimal' : undefined}
            list={offered.length ? listId : undefined} onFocus={e => e.currentTarget.select()}
            onChange={e => { setDraft(e.target.value); setError(''); }} />
        )}
        {offered.length ? <datalist id={listId}>{offered.map(s => <option key={s} value={s} />)}</datalist> : null}
        {error && <span role="alert" className="text-xs text-[var(--neg)]">{error}</span>}
      </span>
    );
  }

  return (
    <>
    <span id={`${listId}-edit-label`} hidden>{t('inlineEdit.edit', { label })}</span>
    {/* #1333 P0.6: the resting state must say "editable" without a pointer — a dashed underline
        plus a pencil (kept at low opacity, full strength on hover/focus) so touch users, who get
        no hover, see the same cue. Read-only values (canEdit false above) stay plain text. */}
    <button ref={editButton} type="button" onClick={e => { e.stopPropagation(); start(); }} aria-labelledby={`${listId}-edit-label ${listId}-edit-value`} data-inline-edit="" title={t('inlineEdit.clickEdit', { label: label.toLowerCase() })}
      disabled={saving} aria-busy={saving || undefined}
      className={cn('group max-w-full rounded px-0.5 -mx-0.5 border-b border-dashed border-[var(--line)] hover:border-[var(--brass-line)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] cursor-text', kind === 'money' || kind === 'number' ? 'text-end' : 'text-start', saving && 'opacity-60', className)}>
      <span id={`${listId}-edit-value`} className="contents">{shown ?? <span className="text-[var(--text)] italic">{placeholder || t('inlineEdit.add')}</span>}</span>
      {saving
        ? <Loader2 aria-hidden="true" className="inline w-3 h-3 ml-1 animate-spin" />
        : <Pencil aria-hidden="true" className="inline w-3 h-3 ml-1 text-[var(--faint)] opacity-60 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity" />}
    </button>
    </>
  );
}

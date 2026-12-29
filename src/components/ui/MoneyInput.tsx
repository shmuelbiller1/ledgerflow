import React, { useEffect, useRef, useState } from 'react';
import { amountStep, minorToMajor, readAmountCents } from '../../lib/utils';
import { currencyDigits } from '../../lib/currencyMinorUnits';
import { isSum, sumCents } from '../../lib/amountExpression';

interface MoneyInputProps {
  /** The amount in minor units of `currency` (cents, yen units, fils). */
  value: number;
  /** The currency the amount is in; it sets the decimals and the parse scale (F-15). */
  currency?: string;
  /** Receives the amount in minor units once the text is a finished amount. */
  onChange: (minorUnits: number) => void;
  id?: string;
  label?: string;
  placeholder?: string;
  /** The smallest accepted amount in minor units; smaller finished amounts are refused. */
  min?: number;
  /** Accessible name when there is no visible label. */
  ariaLabel?: string;
  /** Called after a finished amount is accepted (Enter or leaving the field). */
  onCommit?: () => void;
  /** Enter on a finished amount: where a list of rows goes on. */
  onEnter?: () => void;
  className?: string;
  disabled?: boolean;
  /** An invalid state coming from outside the field (a form's own validation). */
  invalid?: boolean;
  /** The id of the element holding this field's error message. */
  ariaDescribedBy?: string;
  /** Show an empty box (and `placeholder`) when the amount is zero, e.g. journal debit/credit cells. */
  emptyWhenZero?: boolean;
  /** Called when the typed text stops or starts being a finished, accepted amount. */
  onInvalidChange?: (invalid: boolean) => void;
}

/**
 * The value as the text an amount field shows: whole major amounts stay plain ("120", "45"),
 * while fractional amounts use the currency's own decimals (1230 USD cents → "12.30"; 1234 KWD fils → "1.234").
 */
function editText(value: number, currency?: string, emptyWhenZero = false): string {
  if (emptyWhenZero && value === 0) return '';
  const major = minorToMajor(value, currency);
  return Number.isInteger(major) ? String(major) : major.toFixed(currencyDigits(currency));
}

/**
 * F-15: the one money input. Every amount on a form goes through it: the value is kept in minor
 * units of a known currency, the text is parsed with the shared, currency-aware parser (Decimal,
 * so 0.1 + 0.2 never drifts), and the field only commits a *finished* amount — a partial or
 * malformed text is left alone and the field falls back to the last committed value on blur.
 *
 * The input is a text field with `inputMode="decimal"` (not type="number"): number inputs let the
 * browser mangle the text (locale decimals, leading zeros, precision) and report values the parser
 * never saw.
 */
export function MoneyInput({
  value,
  currency,
  onChange,
  id,
  label,
  placeholder,
  min,
  ariaLabel,
  onCommit,
  onEnter,
  className,
  disabled,
  invalid,
  ariaDescribedBy,
  emptyWhenZero = false,
  onInvalidChange,
}: MoneyInputProps) {
  const [text, setText] = useState(() => editText(value, currency, emptyWhenZero));
  const [accepted, setAccepted] = useState(() => editText(value, currency, emptyWhenZero));
  const [badText, setBadText] = useState(false);
  const [prevProps, setPrevProps] = useState({ value, currency, emptyWhenZero });
  const [lastEmitted, setLastEmitted] = useState<number | null>(null);
  const onInvalidRef = useRef(onInvalidChange);
  useEffect(() => { onInvalidRef.current = onInvalidChange; }, [onInvalidChange]);
  useEffect(() => { onInvalidRef.current?.(badText); }, [badText]);

  // An external change (an item picked, a template loaded, the currency switched) refreshes the
  // field, while a prop update echoing the value this input just emitted leaves the typed text
  // intact so keystroke-by-keystroke typing is never reformatted mid-entry.
  if (
    prevProps.value !== value
    || prevProps.currency !== currency
    || prevProps.emptyWhenZero !== emptyWhenZero
  ) {
    const modeChanged =
      prevProps.currency !== currency || prevProps.emptyWhenZero !== emptyWhenZero;
    setPrevProps({ value, currency, emptyWhenZero });
    if (modeChanged || value !== lastEmitted) {
      const formatted = editText(value, currency, emptyWhenZero);
      setText(formatted);
      setAccepted(formatted);
      setLastEmitted(null);
    }
    setBadText(false);
  }

  const accept = (raw: string): boolean => {
    if (emptyWhenZero && raw === '') {
      if (min !== undefined && min > 0) return false;
      if (raw === accepted) return true;
      setAccepted('');
      setLastEmitted(0);
      onChange(0);
      onCommit?.();
      return true;
    }
    // "12." is still being typed: not a finished amount
    if (/[.,]$/.test(raw)) return false;
    // "1200/12" counts as its answer (P-1): the total follows as it is typed, the box shows it when it is left
    const minorUnits = readAmountCents(raw, { currency }) ?? sumCents(raw, currency);
    if (minorUnits === null) return false;
    if (min !== undefined && minorUnits < min) return false;
    if (raw === accepted) return true; // already committed: don't commit twice
    setAccepted(raw);
    setLastEmitted(minorUnits);
    onChange(minorUnits);
    onCommit?.();
    return true;
  };

  const showAnswer = () => {
    const cents = isSum(text) ? sumCents(text, currency) : null;
    if (cents === null) return;
    const answer = editText(cents, currency, emptyWhenZero);
    setText(answer);
    setAccepted(answer);
  };

  return (
    <input
      id={id}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      placeholder={placeholder}
      disabled={disabled}
      aria-label={ariaLabel || label}
      aria-describedby={ariaDescribedBy}
      aria-invalid={invalid || badText || undefined}
      data-money-input
      data-currency={currency}
      value={text}
      step={amountStep(currency)}
      className={['input-field', className || 'w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]'].filter(Boolean).join(' ')}
      onChange={event => {
        const next = event.target.value;
        setBadText(false);
        setText(next);
        // A finished amount is committed as it is typed (the line totals follow immediately);
        // a partial or malformed text is left alone and committed — or reverted — on leave.
        if (!accept(next)) {
          const parsed = readAmountCents(next, { currency }) ?? sumCents(next, currency);
          setBadText(next !== '' && !isSum(`${next}1`) && (parsed === null || (min !== undefined && parsed < min)));
        }
      }}
      onBlur={() => {
        if (!accept(text)) {
          // a partial or malformed amount is not committed: show the last good value
          setText(editText(value, currency, emptyWhenZero));
          setBadText(true);
        } else showAnswer();
      }}
      onKeyDown={event => {
        if (event.key === 'Enter') {
          // Ctrl/⌘+Enter goes on to save the dialog
          if (!event.ctrlKey && !event.metaKey) event.preventDefault();
          if (!accept(text)) {
            setText(editText(value, currency, emptyWhenZero));
            setBadText(true);
          } else if (isSum(text)) showAnswer(); // a sum shows its answer first; the next Enter goes on
          else if (!event.ctrlKey && !event.metaKey) onEnter?.();
        }
      }}
    />
  );
}

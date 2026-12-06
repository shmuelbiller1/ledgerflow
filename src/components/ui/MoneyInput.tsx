import React, { useState } from 'react';
import { amountStep, minorToMajor, readAmountCents } from '../../lib/utils';
import { currencyDigits } from '../../lib/currencyMinorUnits';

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
  className?: string;
  disabled?: boolean;
  /** An invalid state coming from outside the field (a form's own validation). */
  invalid?: boolean;
  /** The id of the element holding this field's error message. */
  ariaDescribedBy?: string;
}

/** The value as the text an amount field shows (1230 cents of USD → "12.30"; 1000 yen → "1000"). */
function editText(value: number, currency?: string): string {
  const major = minorToMajor(value, currency);
  // the currency's own decimals, not a fixed two: yen has none, dinars three, accounting units four
  return major.toFixed(currencyDigits(currency));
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
  className,
  disabled,
  invalid,
  ariaDescribedBy,
}: MoneyInputProps) {
  const [text, setText] = useState(() => editText(value, currency));
  const [accepted, setAccepted] = useState(() => editText(value, currency));
  const [badText, setBadText] = useState(false);
  const [lastSynced, setLastSynced] = useState({ value, currency });

  // An external change (a line total recomputed, a document loaded) refreshes the field. The
  // render-phase adjustment is the React-recommended way to react to a prop change without an effect.
  if (lastSynced.value !== value || lastSynced.currency !== currency) {
    setLastSynced({ value, currency });
    setText(editText(value, currency));
    setAccepted(editText(value, currency));
    setBadText(false);
  }

  const accept = (raw: string): boolean => {
    // "12." is still being typed: not a finished amount
    if (/[.,]$/.test(raw)) return false;
    const minorUnits = readAmountCents(raw, { currency });
    if (minorUnits === null) return false;
    if (min !== undefined && minorUnits < min) return false;
    if (raw === accepted) return true; // already committed: don't commit twice
    setAccepted(raw);
    onChange(minorUnits);
    onCommit?.();
    return true;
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
      className={className || 'w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]'}
      onChange={event => {
        const next = event.target.value;
        setBadText(false);
        setText(next);
        // A finished amount is committed as it is typed (the line totals follow immediately);
        // a partial or malformed text is left alone and committed — or reverted — on leave.
        if (!accept(next)) setBadText(readAmountCents(next, { currency }) === null && next !== '');
      }}
      onBlur={() => {
        if (!accept(text)) {
          // a partial or malformed amount is not committed: show the last good value
          setText(editText(value, currency));
          setBadText(true);
        }
      }}
      onKeyDown={event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          if (!accept(text)) {
            setText(editText(value, currency));
            setBadText(true);
          }
        }
      }}
    />
  );
}

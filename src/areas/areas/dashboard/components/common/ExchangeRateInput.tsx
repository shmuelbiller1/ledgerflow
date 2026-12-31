import React, { useState } from 'react';

/**
 * The exchange rate on an invoice or bill. An empty box is no rate, never a 1: clearing it reports `undefined`. The
 * text being typed is kept as it is ("0." on the way to "0.75") until the person leaves the field.
 */
export default function ExchangeRateInput({ id, rate, onRate, size = '', errorId }: {
  id: string; rate: number | undefined; onRate: (rate: number | undefined) => void;
  /** padding and type style, to line up with the form's other fields */
  size?: string;
  /** the id of the error shown under the field, when there is one */
  errorId?: string;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input id={id} type="number" step="any" min="0.0000000001" value={text ?? rate ?? ''}
      aria-invalid={Boolean(errorId)} aria-describedby={errorId}
      onChange={e => {
        setText(e.target.value);
        const typed = Number.parseFloat(e.target.value);
        onRate(Number.isFinite(typed) && typed > 0 ? typed : undefined);
      }}
      onBlur={() => setText(null)}
      className={`input-field w-full bg-[var(--ink)] border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none ${size}`} />
  );
}

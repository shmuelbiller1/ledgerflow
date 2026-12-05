import { useEffect, useRef, useState } from 'react';
import { lineSerials, lotProblem, normalizeLot, parseSerialList, saleLineSerialProblem } from '../../lib/serialNumbers';

interface LineSerialFieldsProps {
  /** The line's position, 0-based (ids and labels use it). */
  index: number;
  quantity: number;
  serialNumbers?: string[];
  lotNumber?: string;
  errors: Record<string, string>;
  onChange: (patch: { serialNumbers?: string[]; lotNumber?: string }) => void;
}

const joined = (serials: string[]) => serials.join(', ');

/**
 * Q-03: the serial numbers and lot an invoice line's stock item went out with. Recorded on the line
 * for Reports → Serial & Lot Lookup; no stock, cost or posting changes. A problem is set as the
 * field's own validity, so the invoice form refuses to save and says why under the field.
 */
export function LineSerialFields({ index, quantity, serialNumbers, lotNumber, errors, onChange }: LineSerialFieldsProps) {
  const serialId = `inv-item-serials-${index}`;
  const lotId = `inv-item-lot-${index}`;
  const current = joined(lineSerials({ serialNumbers }));
  // the text as typed ("A1, " mid-typing); taken again from the line when the line changes elsewhere
  const [typed, setTyped] = useState({ text: current, forValue: current });
  if (typed.forValue !== current) setTyped({ text: current, forValue: current });
  const serialProblem = saleLineSerialProblem(typed.text, quantity);
  const lotText = lotNumber || '';
  const lotIssue = lotProblem(lotText);

  const serialRef = useRef<HTMLInputElement>(null);
  const lotRef = useRef<HTMLInputElement>(null);
  useEffect(() => { serialRef.current?.setCustomValidity(serialProblem || ''); }, [serialProblem]);
  useEffect(() => { lotRef.current?.setCustomValidity(lotIssue || ''); }, [lotIssue]);

  const shownError = (id: string, problem: string | null) => errors[id] || problem;
  const serialError = shownError(serialId, serialProblem);
  const lotError = shownError(lotId, lotIssue);

  return (
    <div className="col-span-12 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
      <div className="flex flex-col gap-1 min-w-0">
        <label htmlFor={serialId} className="text-[var(--muted)]">Serial numbers (optional)</label>
        <input
          ref={serialRef}
          id={serialId}
          type="text"
          dir="auto"
          value={typed.text}
          placeholder="Separated by commas"
          aria-invalid={Boolean(serialError)}
          aria-describedby={serialError ? `${serialId}-error` : undefined}
          onChange={event => {
            const text = event.target.value;
            const serials = parseSerialList(text);
            setTyped({ text, forValue: joined(serials) });
            onChange({ serialNumbers: serials.length ? serials : undefined });
          }}
          className="w-full min-h-11 px-3 py-1.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl"
        />
        {serialError && <p id={`${serialId}-error`} role="alert" className="text-rose-600 dark:text-rose-400">{serialError}</p>}
      </div>
      <div className="flex flex-col gap-1 min-w-0">
        <label htmlFor={lotId} className="text-[var(--muted)]">Lot (optional)</label>
        <input
          ref={lotRef}
          id={lotId}
          type="text"
          dir="auto"
          value={lotText}
          placeholder="Lot or batch"
          aria-invalid={Boolean(lotError)}
          aria-describedby={lotError ? `${lotId}-error` : undefined}
          onChange={event => onChange({ lotNumber: event.target.value || undefined })}
          onBlur={event => {
            const clean = normalizeLot(event.target.value);
            if (clean !== event.target.value) onChange({ lotNumber: clean || undefined });
          }}
          className="w-full min-h-11 px-3 py-1.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl"
        />
        {lotError && <p id={`${lotId}-error`} role="alert" className="text-rose-600 dark:text-rose-400">{lotError}</p>}
      </div>
      <p className="sm:col-span-2 text-[var(--muted)]">Kept on the line for the serial and lot lookup; they change no stock, cost or posting.</p>
    </div>
  );
}

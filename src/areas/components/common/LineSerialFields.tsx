import { useEffect, useRef, useState } from 'react';
import { lineSerials, lotProblem, normalizeLot, parseSerialList, saleLineSerialProblem } from '../../lib/serialNumbers';
import { commonWords } from '../../locales/areas/common';
import { useArea } from '../../locales/useArea';

interface LineSerialFieldsProps {
  /** The line's position, 0-based (ids and labels use it). */
  index: number;
  quantity: number;
  serialNumbers?: string[];
  lotNumber?: string;
  onChange: (patch: { serialNumbers?: string[]; lotNumber?: string }) => void;
}

const joined = (serials: string[]) => serials.join(', ');

/**
 * Q-03: the serial numbers and lot an invoice line's stock item went out with. Recorded on the line
 * for Reports → Serial & Lot Lookup; no stock, cost or posting changes. A problem is set as the
 * field's own validity, so the invoice form refuses to save. The message shown is always the live
 * check, never the one the form kept at its last save attempt: raising the quantity clears it.
 */
export function LineSerialFields({ index, quantity, serialNumbers, lotNumber, onChange }: LineSerialFieldsProps) {
  const t = useArea(commonWords);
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

  const serialError = serialProblem;
  const lotError = lotIssue;

  return (
    <div className="col-span-12 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
      <div className="flex flex-col gap-1 min-w-0">
        <label htmlFor={serialId} className="text-[var(--muted)]">{t('lineSerialFields.serialNumbersOptional')}</label>
        <input
          ref={serialRef}
          id={serialId}
          type="text"
          dir="auto"
          value={typed.text}
          placeholder={t('lineSerialFields.separatedCommas')}
          aria-invalid={Boolean(serialError)}
          aria-describedby={serialError ? `${serialId}-error` : undefined}
          onChange={event => {
            const text = event.target.value;
            const serials = parseSerialList(text);
            setTyped({ text, forValue: joined(serials) });
            onChange({ serialNumbers: serials.length ? serials : undefined });
          }}
          className="input-field w-full min-h-11 px-3 py-1.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl"
        />
        {serialError && <p id={`${serialId}-error`} role="alert" className="text-[var(--neg)]">{serialError}</p>}
      </div>
      <div className="flex flex-col gap-1 min-w-0">
        <label htmlFor={lotId} className="text-[var(--muted)]">{t('lineSerialFields.lotOptional')}</label>
        <input
          ref={lotRef}
          id={lotId}
          type="text"
          dir="auto"
          value={lotText}
          placeholder={t('lineSerialFields.lotBatch')}
          aria-invalid={Boolean(lotError)}
          aria-describedby={lotError ? `${lotId}-error` : undefined}
          onChange={event => onChange({ lotNumber: event.target.value || undefined })}
          onBlur={event => {
            const clean = normalizeLot(event.target.value);
            if (clean !== event.target.value) onChange({ lotNumber: clean || undefined });
          }}
          className="input-field w-full min-h-11 px-3 py-1.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl"
        />
        {lotError && <p id={`${lotId}-error`} role="alert" className="text-[var(--neg)]">{lotError}</p>}
      </div>
      <p className="sm:col-span-2 text-[var(--muted)]">{t('lineSerialFields.keptLineSerialLotLookup')}</p>
    </div>
  );
}

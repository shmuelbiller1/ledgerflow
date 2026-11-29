import { useEffect, useState } from 'react';
import { runCommand } from '../lib/runCommand';
import type { TaxComponent } from '../lib/tax/resolveLineTax';

type Answer = { ok: true; rate: number; components: TaxComponent[] } | { ok: false; reason?: string; message?: string };
export type AddressRateState = { ok: true; rate: number; components: TaxComponent[]; note?: undefined } | { ok: false; note?: string };

const NONE: AddressRateState = { ok: false };

/**
 * The full US sales tax rate for a customer's street address (server: /api/v1/tax/address-rate, OpenTaxRate).
 * Asks only when a state and an address are given; "not set up" stays silent, other refusals give a short note.
 * Each answer is kept with the question it answers, so a changed address never shows the old address's rate.
 */
export function useAddressRate(state: string | undefined, address: string | undefined, date: string | undefined): AddressRateState {
  const street = (address || '').replace(/\s+/g, ' ').trim();
  const key = state && street.length >= 5 ? new URLSearchParams({ state, address: street, ...(date ? { date } : {}) }).toString() : '';
  const [answer, setAnswer] = useState<{ key: string; value: AddressRateState }>({ key: '', value: NONE });
  useEffect(() => {
    if (!key) return;
    let live = true;
    runCommand<Answer>({ path: `/api/v1/tax/address-rate?${key}` })
      .then(a => {
        if (!live) return;
        if (a?.ok) setAnswer({ key, value: { ok: true, rate: a.rate, components: a.components } });
        else if (a && a.reason !== 'not-set-up') setAnswer({ key, value: { ok: false, note: a.message } });
      })
      .catch(() => { /* the state rate note stands */ });
    return () => { live = false; };
  }, [key]);
  return key && answer.key === key ? answer.value : NONE;
}

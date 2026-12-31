import { useEffect, useState } from 'react';
import { runCommand } from '../lib/runCommand';
import type { TaxComponent } from '../areas/tax/domain/tax/resolveLineTax';

type Answer = { ok: true; rate: number; components: TaxComponent[]; state?: string; source?: string } | { ok: false; reason?: string; message?: string };
export type AddressRateState = { ok: true; rate: number; components: TaxComponent[]; source?: string; note?: undefined } | { ok: false; note?: string };

const NONE: AddressRateState = { ok: false };

/**
 * The full US sales tax rate for a customer's saved address (server: /api/v1/tax/address-rate, OpenTaxRate).
 * FLO-6: the browser names the customer and the books; the server reads the customer's saved address and tax place
 * itself (services/customerTaxAddress.ts), so the street address is never sent from here. Asks only when the state
 * rate is known, the customer is saved and has an address; "not set up" stays silent, other refusals give a short note.
 * An answer for another state than the one the invoice's suggestion is for is not used (the customer changed).
 * Each answer is kept with the question it answers, so a changed customer never shows the old customer's rate.
 * `revision` is what the browser holds of the customer's address and tax place: it is never sent, but an edit to the
 * customer while the invoice is open (the related-record drawer keeps the form mounted) asks again, so a move within
 * the same state never keeps the old address's rate.
 */
export function useAddressRate(state: string | undefined, customer: { workspaceId?: string | null; customerId?: string; hasAddress: boolean; revision?: string }, date: string | undefined): AddressRateState {
  const { workspaceId, customerId, hasAddress, revision = '' } = customer;
  const query = state && workspaceId && customerId && hasAddress
    ? new URLSearchParams({ workspaceId, customerId, ...(date ? { date } : {}) }).toString() : '';
  // the answer is kept per query and revision; only the query goes to the server
  const key = query ? `${query}#${revision}` : '';
  const [answer, setAnswer] = useState<{ key: string; state?: string; value: AddressRateState }>({ key: '', value: NONE });
  useEffect(() => {
    if (!key) return;
    let live = true;
    runCommand<Answer>({ path: `/api/v1/tax/address-rate?${query}` })
      .then(a => {
        if (!live) return;
        if (a?.ok) setAnswer({ key, state: a.state, value: { ok: true, rate: a.rate, components: a.components, ...(a.source ? { source: a.source } : {}) } });
        else if (a && a.reason !== 'not-set-up') setAnswer({ key, value: { ok: false, note: a.message } });
      })
      .catch(() => { /* the state rate note stands */ });
    return () => { live = false; };
  }, [key, query]);
  if (!key || answer.key !== key) return NONE;
  if (answer.value.ok && answer.state && answer.state !== state) return NONE;
  return answer.value;
}

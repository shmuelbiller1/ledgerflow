import { useState } from 'react';
import { matchPartyByName } from '../../../lib/contacts';
import { clearFreeInvoice, readFreeInvoice } from '../../../lib/freeInvoice';
import { useAuthStore } from '../../../stores/useAuthStore';
import type { Customer, Invoice } from '../../../types';

/** EU-I3: the maker's "Bill to" becomes an existing customer of that name, or a new one the form creates on save. */
function withCustomer(draft: Partial<Invoice>, customers: Customer[]): Partial<Invoice> {
  // the shared resolver: an exact name wins, a loose match counts only when it is the only one
  const { party, ambiguous } = matchPartyByName(customers, (draft.customerName || '').trim());
  if (party) return { ...draft, customerId: party.id, customerName: party.name };
  // two customers fit the name: leave the choice to the person instead of guessing one
  if (ambiguous) return { ...draft, customerId: undefined };
  return { ...draft, customerId: `new-${crypto.randomUUID()}` };
}

/** The invoice form of the Sales screen: whether it is open, what it starts with, and a draft that came from the free invoice maker. */
export function useFreeInvoiceDraft(customers: Customer[]) {
  // EU-I3: a draft from the free maker opens in the sample company or in the signed-in workspace that stashed it
  const sampleSession = useAuthStore(st => st.isGuest && !st.user);
  const signedInUid = useAuthStore(st => st.user?.uid);
  const workspaceIdNow = useAuthStore(st => st.currentWorkspaceId);
  const currentFreeSessionKey = `${sampleSession}:${signedInUid || ''}:${workspaceIdNow || ''}`;
  const [freeDraftSessionKey, setFreeDraftSessionKey] = useState(currentFreeSessionKey);
  const [freeDraftDismissed, setFreeDraftDismissed] = useState(false);
  const [freeDraft, setFreeDraft] = useState<Partial<Invoice> | null>(() => (
    typeof window === 'undefined' || (!sampleSession && !signedInUid)
      ? null
      : readFreeInvoice(window.localStorage, { sample: sampleSession, uid: signedInUid, workspaceId: workspaceIdNow || undefined })
  ));
  const [isInvoiceModalOpen, setIsInvoiceModalOpen] = useState(Boolean(freeDraft));
  const [newInvoiceFor, setNewInvoiceFor] = useState<Partial<Invoice> | undefined>(() => (freeDraft ? withCustomer(freeDraft, customers) : undefined));
  if (currentFreeSessionKey !== freeDraftSessionKey) {
    setFreeDraftSessionKey(currentFreeSessionKey);
    if (!freeDraft && !freeDraftDismissed && typeof window !== 'undefined' && (sampleSession || (signedInUid && workspaceIdNow))) {
      const loaded = readFreeInvoice(window.localStorage, { sample: sampleSession, uid: signedInUid, workspaceId: workspaceIdNow || undefined });
      if (loaded) {
        setFreeDraft(loaded);
        setNewInvoiceFor(withCustomer(loaded, customers));
        setIsInvoiceModalOpen(true);
      }
    }
  }
  // A free-maker draft whose customer was only typed ('new-…') takes the real customer once the list
  // has it. The result is written back into state once, so the modal's initial invoice keeps one
  // reference and a later customers update never refills the form over the person's edits.
  if (newInvoiceFor?.metadata?.source === 'free-invoice-maker' && typeof newInvoiceFor.customerId === 'string'
    && newInvoiceFor.customerId.startsWith('new-') && customers.length > 0) {
    const resolved = withCustomer(newInvoiceFor, customers);
    if (typeof resolved.customerId === 'string' && !resolved.customerId.startsWith('new-')) {
      setNewInvoiceFor({ ...newInvoiceFor, customerId: resolved.customerId, customerName: resolved.customerName });
    }
  }
  const finishFreeDraft = () => {
    setFreeDraftDismissed(true);
    if (freeDraft) clearFreeInvoice(window.localStorage);
  };
  const claimFreeDraft = (draft: Partial<Invoice>) => {
    setFreeDraft(draft);
    setNewInvoiceFor(withCustomer(draft, customers));
    setIsInvoiceModalOpen(true);
  };
  return { sampleSession, signedInUid, workspaceIdNow, isInvoiceModalOpen, setIsInvoiceModalOpen, newInvoiceFor, setNewInvoiceFor,
    freeDraftHidden: Boolean(freeDraft) || freeDraftDismissed, claimFreeDraft, finishFreeDraft };
}

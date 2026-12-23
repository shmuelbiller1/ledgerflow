import { workspaceActionScope } from '../lib/workspaceActionScope';
import { useCallback, useRef } from 'react';
import { toast } from 'sonner';
import { buildDraftCreditNoteFromInvoice } from '../lib/draftCreditNoteFromInvoice';
import { getLocalDateISO } from '../lib/utils';
import { nextDocumentNumber } from '../services/documentNumbers';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { useBookCurrency } from './useBookCurrency';
import { useEntityOperations } from './useEntityOperations';
import { useLedgerCollections } from './useLedgerCollections';
import type { Invoice } from '../types';
import { actionsWords } from '../locales/areas/actions';

/**
 * One-click action to create a non-posting `status: 'draft'` credit note from an issued invoice
 * and open Credit Notes so the user can review, adjust, or issue it (A-185).
 */
export function useDraftCreditNoteFromInvoice() {
  useLedgerCollections('creditNotes', 'customers');
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  const workspaceCurrency = useBookCurrency();
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const customers = useLedgerStore(s => s.customers);
  const setActiveTab = useUIStore(s => s.setActiveTab);
  const { addEntity } = useEntityOperations();
  const busyRef = useRef(false);

  return useCallback(async (invoice: Invoice): Promise<boolean> => {
    if (busyRef.current) return false;
    busyRef.current = true;
    const scope = workspaceActionScope();
    try {
      if (!currentWorkspaceId || (invoice.workspaceId && invoice.workspaceId !== currentWorkspaceId)) return false;
      let latestCredits = useLedgerStore.getState().creditNotes || creditNotes || [];
      let number: string;
      if (isGuest) {
        const nextSeq = latestCredits.length + 1;
        number = `CN-DRAFT-${String(nextSeq).padStart(4, '0')}`;
      } else {
        try {
          number = await nextDocumentNumber(currentWorkspaceId || '', 'creditNote');
        } catch (err) {
          toast.error(actionsWords.t('useDraftCreditNoteFromInvoice.notSavedNoDocumentNumber'), {
            description: err instanceof Error ? err.message : String(err),
          });
          return false;
        }
      }

      if (!scope.isCurrent()) return false;
      latestCredits = useLedgerStore.getState().creditNotes || [];
      const customerNameFallback = (customers || []).find(c => c.id === invoice.customerId)?.name;
      const built = buildDraftCreditNoteFromInvoice({
        invoice,
        creditNotes: latestCredits,
        number,
        date: getLocalDateISO(new Date()),
        workspaceCurrency,
        customerNameFallback,
      });
      if (!built.ok) {
        toast.error(built.reason);
        return false;
      }

      const saved = await addEntity(
        'creditNotes',
        built.creditNote,
        actionsWords.t('useDraftCreditNoteFromInvoice.draftCreditNoteCreatedReview', { number }),
      );
      if (!saved || !scope.isCurrent()) return false;
      setActiveTab('credit-notes');
      return true;
    } finally {
      scope.dispose();
      busyRef.current = false;
    }
  }, [addEntity, creditNotes, currentWorkspaceId, customers, isGuest, setActiveTab, workspaceCurrency]);
}

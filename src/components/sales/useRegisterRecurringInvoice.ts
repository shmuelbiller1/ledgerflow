import { useCallback } from 'react';
import type { Invoice } from '../../types';
import { scheduleAfterSave } from '../../lib/recurringInvoices';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import type { useEntityOperations } from '../../hooks/useEntityOperations';
import { useLedgerStore } from '../../stores/useLedgerStore';

type Entities = ReturnType<typeof useEntityOperations>;

/** After an invoice is saved: starts its schedule when it was just set to repeat, or gives the one it has its new interval. */
export function useRegisterRecurringInvoice(addEntity: Entities['addEntity'], updateEntity: Entities['updateEntity']) {
  useLedgerCollections('recurring');
  return useCallback(
    async (inv: Invoice, before?: Partial<Invoice>) => {
      const change = scheduleAfterSave(inv, before, useLedgerStore.getState().recurring || []);
      if (!change) return;
      if ('create' in change) await addEntity('recurring', change.create, 'Recurring schedule registered');
      else await updateEntity('recurring', change.id, { frequency: change.frequency });
    },
    [addEntity, updateEntity],
  );
}

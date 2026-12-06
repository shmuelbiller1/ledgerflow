import { useCallback } from 'react';
import type { Invoice } from '../../types';
import { getLocalDateISO } from '../../lib/utils';
import { calculateNextOccurrence } from '../../lib/recurringEngine';
import type { useEntityOperations } from '../../hooks/useEntityOperations';

type AddEntity = ReturnType<typeof useEntityOperations>['addEntity'];

/**
 * The recurring-schedule row a recurring invoice creates after the invoice itself is saved.
 * Extracted so the Sales screen stays under the per-file line budget; it only needs the
 * entity writer and the recurring-engine helpers.
 */
export function useRegisterRecurringInvoice(addEntity: AddEntity) {
  return useCallback(
    async (inv: Invoice) => {
      const startDateStr = inv.date || getLocalDateISO();
      const anchorDay = Number(startDateStr.split('-')[2]) || 1;
      const nextOcc = calculateNextOccurrence(startDateStr, inv.recurringInterval || 'monthly', anchorDay);
      const {
        id: _id, number: _number, status: _status, date: _date, dueDate, amountPaidCents: _paid, depositCents: _deposit,
        paymentToken: _token, metadata: _metadata, type: _type, recurringInterval: _interval, createdAt: _created,
        updatedAt: _updated, ...invoiceFields
      } = inv;
      const dueDays = dueDate && startDateStr ? Math.max(0, Math.round((Date.parse(`${String(dueDate).slice(0, 10)}T00:00:00Z`) - Date.parse(`${startDateStr.slice(0, 10)}T00:00:00Z`)) / 86400000)) : 30;
      await addEntity('recurring', {
        description: `Recurring Invoice: ${inv.customerName || 'Customer'} - ${inv.number || 'Standard'}`,
        amountCents: inv.amountCents || 0,
        frequency: inv.recurringInterval || 'monthly',
        nextOccurrence: nextOcc,
        anchorDay,
        isActive: true,
        status: 'active',
        type: 'invoice',
        payee: inv.customerName || '',
        invoiceTemplate: { ...invoiceFields, dueDays },
        template: {
          description: `Invoice: ${inv.customerName || 'Customer'}`,
          amountCents: inv.amountCents || 0,
          customerId: inv.customerId,
          tags: ['recurring', 'invoice', ...(inv.tags || [])],
        },
      }, 'Recurring schedule registered');
    },
    [addEntity],
  );
}

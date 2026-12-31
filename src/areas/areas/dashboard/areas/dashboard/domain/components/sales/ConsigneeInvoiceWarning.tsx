/**
 * BF-05 phase 1: Non-blocking warning on an invoice when a line draws stock from a consignee
 * location (`consignment: { kind: 'at-customer', customerId }`) assigned to a different customer.
 */
import React, { useMemo } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { invoiceConsigneeCustomerWarnings } from '../../lib/consignmentStock';
import { salesWords } from '../../locales/areas/sales';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';

export interface ConsigneeInvoiceWarningProps {
  customerId?: string;
  lines: Array<{ quantity?: number; dimensions?: Record<string, string> }>;
  customers?: Array<{ id: string; name?: string }>;
}

export function ConsigneeInvoiceWarning({ customerId, lines, customers }: ConsigneeInvoiceWarningProps) {
  const t = useArea(salesWords);
  const nodes = useLedgerStore(s => s.dimensionNodes || []);
  const warnings = useMemo(
    () => invoiceConsigneeCustomerWarnings({ customerId, lines, nodes, customers }),
    [customerId, lines, nodes, customers],
  );
  if (warnings.length === 0) return null;

  return (
    <div role="status" className="mt-2 rounded-xl border border-[var(--warn-line)]/30 bg-[var(--warn)]/10 p-3 text-xs text-[var(--text)] space-y-1">
      {warnings.map(w => (
        <p key={w.locationId}>
          {fillNodes(t('consigneeInvoiceWarning.lineDrawsFromConsigneeLocation'), { part: <strong><bdi>{w.locationName}</bdi></strong>, part2: <strong><bdi>{w.consigneeCustomerName}</bdi></strong>, part3: <strong><bdi>{w.invoiceCustomerName}</bdi></strong> })}
        </p>
      ))}
    </div>
  );
}

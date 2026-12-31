import { useCallback, useMemo } from 'react';
import { computeIncomeBySource, type IncomeBySourceBreakdown } from '../lib/reportGenerators';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import type { ChartAccount, Transaction } from '../types';
import { useLedgerCollections } from './useLedgerCollections';
import type { RangeReportRead } from './useServerRangeReport';
import { useServerBreakdown } from './useServerBreakdown';

/** L-123 step 4e: income by source (customer, else payee, line description or account), from the server when the loaded lists may be short. */
export function useServerIncomeBySource(from: string | undefined, to: string | undefined): { sources: IncomeBySourceBreakdown[] } & RangeReportRead {
  // a list that has not arrived names nobody: the server answers until all three are here
  const { loading } = useLedgerCollections('creditNotes', 'customers', 'invoices');
  const failed = useDataNeedsStore(s => Boolean(s.failed.creditNotes || s.failed.customers || s.failed.invoices));
  const customers = useLedgerStore(s => s.customers);
  const invoices = useLedgerStore(s => s.invoices);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const mayBeShort = useLedgerStore(s => Boolean(s.truncatedCollections?.customers || s.truncatedCollections?.invoices || s.truncatedCollections?.creditNotes));
  // who each customer and document names: a renamed customer asks the server again
  const key = useMemo(() => JSON.stringify([(customers || []).map(c => [c.id, c.name, c.email]), ...[invoices || [], creditNotes || []].map(list => list.map(d => [d.id, d.customerId, d.customerName]))]), [customers, invoices, creditNotes]);
  const compute = useCallback((accounts: ChartAccount[], transactions: Transaction[], start: string | undefined, end: string | undefined, currency: string | undefined) =>
    computeIncomeBySource(accounts, transactions, start, end, currency, { customers, invoices, creditNotes }), [customers, invoices, creditNotes]);
  const { rows, ...read } = useServerBreakdown('income-by-source', 'sources', from, to, compute, { key, mayBeShort: mayBeShort || loading || failed });
  return { sources: rows, ...read };
}

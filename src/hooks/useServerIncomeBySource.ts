import { useCallback } from 'react';
import { computeIncomeBySource, type IncomeBySourceBreakdown } from '../lib/reportGenerators';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { ChartAccount, Transaction } from '../types';
import { useLedgerCollections } from './useLedgerCollections';
import type { RangeReportRead } from './useServerRangeReport';
import { useServerBreakdown } from './useServerBreakdown';

const NAMED_IN = ['creditNotes', 'customers', 'invoices'] as const;

/** L-123 step 4e: income by source (customer, else payee, line description or account), from the server when the loaded lists may be short. */
export function useServerIncomeBySource(from: string | undefined, to: string | undefined): { sources: IncomeBySourceBreakdown[] } & RangeReportRead {
  useLedgerCollections('creditNotes', 'customers', 'invoices');
  const customers = useLedgerStore(s => s.customers);
  const invoices = useLedgerStore(s => s.invoices);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const compute = useCallback((accounts: ChartAccount[], transactions: Transaction[], start: string | undefined, end: string | undefined, currency: string | undefined) =>
    computeIncomeBySource(accounts, transactions, start, end, currency, { customers, invoices, creditNotes }), [customers, invoices, creditNotes]);
  const { rows, ...read } = useServerBreakdown('income-by-source', 'sources', from, to, compute, NAMED_IN);
  return { sources: rows, ...read };
}

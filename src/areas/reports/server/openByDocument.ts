/**
 * What is still owed on every invoice (bill) and every credit not used yet on a day, for the whole books or a label. The aging
 * reports add these up and the lists of open documents show them one by one, so the two cannot say something else.
 */
import { agingParts, outstandingAsOfCents } from '../../../lib/aging';
import { getDateInTimezoneISO } from '../../../lib/calendarDate';
import { loadAgingSettlements, loadCreditOpenSettlements } from '../../../server/reports/agingSettlements';
import { documentVoidDates } from '../../../server/reports/documentVoidDates';
import { toBaseCents } from '../../../server/reports/partyReports';
import { loadWorkspaceCollection, type ReportComputeContext } from '../../../server/services/registeredReportCore';
import type { Bill, ChartAccount, CreditNote, Customer, Invoice, Payment, Transaction, Vendor, VendorCredit } from '../../../types';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { unappliedPaymentCredits } from '../../accounting/public';
import { documentLabelShares } from './documentLabelShares';
import { documentLabelsOrRefusal, effectiveDocDate } from './reportLabels';
import { paidBack, settledLabels } from './settledLabels';

export interface OpenDocument { doc: Invoice | Bill; date: string; partyId: string; /** what falls due when, `days` late (0 or less: not yet) */ parts: Array<{ days: number; cents: number }>; openCents: number }
export interface OpenCredit { credit: CreditNote | VendorCredit; date: string; openCents: number }
export interface UnappliedCredit { paymentId: string; partyId: string; partyName: string; cents: number }

/** Amounts are in the books' currency; with a label, only the part under it. */
export async function openByDocument(ctx: ReportComputeContext, side: 'ar' | 'ap', params: { asOfDate?: string; labels?: string }) {
  const isAr = side === 'ar', docType = isAr ? 'invoice' : 'bill';
  const { workspaceId, baseCurrency, timezone } = ctx.scope;
  const asOfIso = params.asOfDate ?? getDateInTimezoneISO(new Date(), timezone);
  const [docs, parties, settlements, voidDates, creditDocs, chart, payments, allocations, transactions] = await Promise.all([
    loadWorkspaceCollection<Invoice | Bill>(ctx.db, isAr ? 'invoices' : 'bills', workspaceId),
    loadWorkspaceCollection<Customer | Vendor>(ctx.db, isAr ? 'customers' : 'vendors', workspaceId),
    loadAgingSettlements(ctx.db, workspaceId, docType, baseCurrency),
    documentVoidDates(ctx.db, workspaceId, docType),
    loadWorkspaceCollection<CreditNote | VendorCredit>(ctx.db, isAr ? 'creditNotes' : 'vendorCredits', workspaceId),
    loadWorkspaceCollection<ChartAccount>(ctx.db, 'chartAccounts', workspaceId),
    loadWorkspaceCollection<Payment>(ctx.db, 'payments', workspaceId),
    loadWorkspaceCollection<Record<string, unknown>>(ctx.db, 'paymentAllocations', workspaceId),
    loadWorkspaceCollection<Transaction>(ctx.db, 'transactions', workspaceId),
  ]);
  const creditEvents = await loadCreditOpenSettlements(ctx.db, workspaceId, isAr ? 'customer' : 'vendor', creditDocs);
  const labels = await documentLabelsOrRefusal(ctx, params.labels);
  const [shares, taken] = labels ? await Promise.all([documentLabelShares(ctx.db, workspaceId, { currency: baseCurrency, mappings: ctx.workspaceData.defaultAccountMappings as Record<string, string> | undefined }, labels), settledLabels(ctx.db, workspaceId, asOfIso)]) : [];
  const inBooks = (doc: Invoice | Bill | CreditNote | VendorCredit) => toBaseCents(doc.amountCents || 0, doc.exchangeRate, doc.currency, baseCurrency);

  const documents: OpenDocument[] = [];
  for (const doc of docs) {
    const date = effectiveDocDate(doc);
    if (!date) continue;
    const rec = doc as unknown as Record<string, unknown>;
    const partyId = String(rec[isAr ? 'customerId' : 'vendorId'] || 'unassigned');
    const norm = { ...doc, date, ...(isAr ? { customerId: partyId } : { vendorId: partyId }) } as Invoice | Bill;
    const open = outstandingAsOfCents(norm, settlements, asOfIso, baseCurrency, voidDates);
    if (open === 0) continue;
    const late = agingParts(norm, open, asOfIso, baseCurrency), due = late.map(part => part.cents);
    // a label has its part of each amount that falls due
    const here = shares && taken ? shares.ofOpen(isAr ? 'invoices' : 'bills', doc, inBooks(doc), due, taken(docType, doc.id)) : due;
    if (!here?.some(cents => cents !== 0)) continue;
    documents.push({ doc, date, partyId, parts: late.map((part, i) => ({ days: part.days, cents: here[i] })), openCents: here.reduce((sum, cents) => sum + cents, 0) });
  }

  const credits: OpenCredit[] = [];
  const ISSUED_CREDITS = new Set(['open', 'applied', 'partially_applied']);
  for (const credit of creditDocs) {
    if (!ISSUED_CREDITS.has(String(credit.status || ''))) continue;
    const issuedOn = effectiveDocDate(credit);
    if (!issuedOn || issuedOn > asOfIso) continue;
    const rec = credit as unknown as Record<string, unknown>;
    const mine = creditEvents.refunds.filter(r => r.creditId === credit.id);
    const undated = Math.max(0, (Number(rec.refundedCents) || 0) - mine.reduce((sum, r) => sum + r.cents, 0));
    const issuedBase = toBaseCents(
      (Number(rec.amountCents) || 0) - undated,
      typeof rec.exchangeRate === 'number' ? rec.exchangeRate : undefined,
      typeof rec.currency === 'string' ? rec.currency : undefined,
      baseCurrency,
    );
    const usedAsOf = creditEvents.uses.filter(u => u.creditId === credit.id && u.date <= asOfIso).reduce((sum, u) => sum + u.baseSettledCents, 0);
    const refundedAsOf = mine.filter(r => r.date <= asOfIso).reduce((sum, r) => sum + r.baseTakenCents, 0);
    const left = issuedBase - usedAsOf - refundedAsOf;
    const creditType = isAr ? 'creditNote' : 'vendorCredit';
    const open = left !== 0 && shares && taken ? shares.ofOpen(`${creditType}s`, credit, inBooks(credit), [left], [...paidBack(mine, asOfIso), ...taken(creditType, credit.id)])?.[0] ?? 0 : left;
    if (open !== 0) credits.push({ credit, date: issuedOn, openCents: open });
  }

  const names = new Map(parties.map(p => [p.id, p.name || p.id]));
  /** The customer (supplier) as recorded, else as the document names it. */
  const partyName = (id: string, doc: Record<string, unknown>) => names.get(id) || String(doc[isAr ? 'customerName' : 'vendorName'] || doc.entityName || id);

  // TB-3 + TB-24: unapplied customer (vendor) money held on the control accounts is a credit per party, not an old invoice.
  // A label filter covers documents only, so these unlabelled credits are left out of a labelled view.
  const control = new Set(chart.filter(account => resolveAccountRole(account) === side).map(account => account.id));
  const unappliedCredits: UnappliedCredit[] = labels ? [] : unappliedPaymentCredits({
    side, baseCurrency, asOf: asOfIso, controlAccountIds: control, payments,
    transactions, allocations: allocations as never,
  }).map(row => ({ ...row, partyName: names.get(row.partyId) || row.partyId }));
  return { asOfIso, labels, documents, credits, unappliedCredits, partyName, hasDocuments: docs.length > 0 };
}

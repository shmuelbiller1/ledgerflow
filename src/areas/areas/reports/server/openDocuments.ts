/** Every invoice not paid in full, and every bill still to pay: the documents behind the aging reports, one by one, the latest first. */
import { addDaysYMD } from '../../../lib/calendarDate';
import { registeredReportsRows } from '../../../locales/both/registered-reports';
import { FULL_LABEL_SUPPORT } from '../../../lib/labelExpression';
import { z } from '../../../lib/validation';
import type { ReportRow } from '../../../server/reports/registry';
import { activityNote } from '../../../server/reports/labelledReports';
import { dayParam, defineReport, labelsParam, reportColsFromRows } from '../../../server/services/registeredReportCore';
import { openByDocument, type OpenDocument } from './openByDocument';

type Words = { en: string; he: string; es: string };
/** Copied: a row of the word table is a live object, which the assistants' read cache cannot keep. */
const wordsOf = (row: string): Words => { const { en, he, es } = (registeredReportsRows as Record<string, Words>)[`openDocuments.${row}`]; return { en, he, es }; };

/**
 * The day the oldest part still open is due: what a customer holds back has a day of its own, and none until one is agreed.
 * Read from the days late, so the two always say the same.
 */
function dueDayOf({ doc, date, parts, openCents }: OpenDocument, asOf: string): string | null {
  if (openCents < 0) return String(doc.dueDate || date).slice(0, 10);
  const days = parts.filter(part => part.cents !== 0 && Number.isFinite(part.days)).map(part => part.days);
  return days.length ? addDaysYMD(asOf, -Math.max(...days)) : null;
}

function openDocumentsReport(side: 'ar' | 'ap') {
  const isAr = side === 'ar', title = wordsOf(isAr ? 'invoicesTitle' : 'billsTitle');
  return defineReport({
    id: isAr ? 'open-invoices' : 'open-bills',
    title: title.en, titleHe: title.he, titleEs: title.es,
    category: isAr ? 'receivables' : 'payables',
    description: isAr ? 'Each invoice that is not paid in full: customer, number, dates, how many days late and what is open; credit notes not used yet are below zero. Adds up to the receivables aging.'
      : 'Each bill still to pay: vendor, number, dates, how many days late and what is open; vendor credits not used yet are below zero. Adds up to the payables aging.',
    paramsSchema: z.object({ asOfDate: dayParam.optional(), labels: labelsParam.optional() }).strict(),
    contract: {
      dates: 'as-of', basis: ['accrual'], currency: 'workspace-base', figures: 'documents', openingBalances: 'not-applicable',
      labels: { support: FULL_LABEL_SUPPORT, openingBalancesWithLabels: 'not-applicable' },
      notes: 'The documents behind the aging report of the same day and label, which has the same total. dueDate is the day of the oldest part still open and daysLate counts from it; lateCents is the part that is due already. A document without a due date is due on its own date. A credit has no due date, and neither has what a customer holds back until a day is agreed. With a label filter: only the part of each document under it.',
    },
    columns: reportColsFromRows(registeredReportsRows, 'openDocuments', [
      ['party', isAr ? 'customer' : 'vendor', 'text'], ['number', 'number', 'text'], ['kind', 'kind', 'text'], ['date', 'date', 'date'], ['dueDate', 'dueDate', 'date'],
      ['daysLate', 'daysLate', 'integer'], ['lateCents', 'late', 'money_cents'], ['openCents', 'open', 'money_cents'],
    ]),
    emptyMessage: isAr ? 'No open customer receivables.' : 'No open vendor payables.',
    async compute(ctx, params) {
      const { asOfIso, labels, documents, credits, unappliedCredits, partyName, hasDocuments } = await openByDocument(ctx, side, params);
      const kind = wordsOf(isAr ? 'invoice' : 'bill'), creditKind = wordsOf(isAr ? 'creditNote' : 'vendorCredit'), payWords = wordsOf('unappliedPayment');
      const open = documents.map(open => {
        const { doc, date, partyId, parts, openCents } = open;
        const rec = doc as unknown as Record<string, unknown>;
        const late = parts.filter(part => part.days > 0 && part.cents !== 0);
        return { id: doc.id, partyId, words: kind, cells: {
          party: partyName(partyId, rec), number: String(doc.number || ''), kind: kind.en, date, dueDate: dueDayOf(open, asOfIso),
          daysLate: Math.max(0, ...late.map(part => part.days)), lateCents: late.reduce((sum, part) => sum + part.cents, 0), openCents,
        } };
      });
      open.sort((a, b) => b.cells.daysLate - a.cells.daysLate || (a.cells.dueDate ?? '9999').localeCompare(b.cells.dueDate ?? '9999') || b.cells.openCents - a.cells.openCents || a.id.localeCompare(b.id));
      const unused = credits.map(({ credit, date, openCents }) => {
        const rec = credit as unknown as Record<string, unknown>, partyId = String(rec[isAr ? 'customerId' : 'vendorId'] || 'unassigned');
        return { id: credit.id, partyId, words: creditKind, cells: { party: partyName(partyId, rec), number: String(rec.number || ''), kind: creditKind.en, date, dueDate: null, daysLate: null, lateCents: 0, openCents: -openCents } };
      });
      const unapplied = unappliedCredits.map(({ paymentId, partyId, partyName: name, cents, }) => ({ id: `unapplied:${paymentId}`, partyId, words: payWords, cells: {
        party: name, number: '', kind: payWords.en, date: asOfIso, dueDate: null, daysLate: null, lateCents: 0, openCents: -cents,
      } }));
      const rows: ReportRow[] = [...open, ...unused, ...unapplied].map(({ id, partyId, words, cells }) => ({ id, cells, cellWords: { kind: words }, drilldown: { kind: 'party', targetId: partyId, endDate: asOfIso } }));
      const lateCents = open.reduce((sum, row) => sum + row.cells.lateCents, 0), openCents = rows.reduce((sum, row) => sum + Number(row.cells.openCents), 0);
      return {
        rows,
        totals: { party: 'Total', lateCents, openCents },
        metadata: { asOfDate: asOfIso, documentCount: open.length, creditCount: unused.length, unappliedCount: unapplied.length, lateCents, openCents, hasDocuments },
        scope: { period: { asOfDate: asOfIso, endDate: asOfIso }, ...(labels ? { labelFilter: { ...activityNote(labels), note: `Only the part of each open document where ${labels.description}, as it stood on ${asOfIso}.` } } : {}) },
      };
    },
  });
}

export const openInvoicesReport = openDocumentsReport('ar');
export const openBillsReport = openDocumentsReport('ap');

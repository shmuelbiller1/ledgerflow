import { registerErrorRemedy, type DescribedError } from '../../../lib/errorRemedies';
import { remediesRows } from '../../../locales/both/remedies';
import type { Language } from '../../../locales/config';
import type { Invoice } from '../../../types';

/** True when payment, credit or write-off records own the invoice's settlement state and status. */
export function invoiceHasRecordedMoney(invoice: Partial<Invoice> | undefined): boolean {
  if (!invoice) return false;
  return ['paid', 'partially_paid', 'written_off'].includes(String(invoice.status))
    || Number(invoice.amountPaidCents) > 0
    || Number(invoice.settledByRecordsCents) > 0
    || Number(invoice.writtenOffCents) > 0;
}

/** The refusal when an edit tries to change a paid, partially paid or written-off document. */
const paidDocumentEdit = /cannot change the (total|deposit) of a paid or partially paid|total cannot be less than the .*already paid, credited|credite?d or written off|cannot change a settled or written-off/;

type Row = Partial<Record<Language, string>> | undefined;

function copyIn(language: Language): DescribedError {
  const text = (key: string): string => {
    const value = ((remediesRows as unknown as Record<string, Row>)[key] ?? {})[language];
    return typeof value === 'string' && value.trim()
      ? value
      : ((remediesRows as unknown as Record<string, Row>)[key]?.en ?? '');
  };
  return {
    title: text('errorRemediesCopy.paidDocumentEdit.title'),
    remedy: text('errorRemediesCopy.paidDocumentEdit.remedy'),
  };
}

const copy: Record<Language, DescribedError> = {
  en: copyIn('en'),
  he: copyIn('he'),
  es: copyIn('es'),
};

registerErrorRemedy({ id: 'paidDocumentEdit', test: paidDocumentEdit, copy });

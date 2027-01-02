/** The number a new invoice form shows until it is saved; the real number is taken only on save. */
export const PROVISIONAL_INVOICE_NUMBER = 'INV-…';

export function isProvisionalInvoiceNumber(value: unknown): boolean {
  return typeof value === 'string' && value.trim() === PROVISIONAL_INVOICE_NUMBER;
}

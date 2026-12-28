/**
 * G-17 (#1207) step 4: the rows of the vendor upload inbox, as the browser reads them (`vendorUploads` is
 * written only by the server: the public upload route and `vendorupload.accept` / `vendorupload.reject`).
 */

/** One file a vendor sent through their upload link (`vendorUploads`, written only by the server). */
export interface VendorUploadRow {
  id: string;
  vendorId: string;
  reference: string;
  documentId?: string;
  fileName: string;
  receivedAt: string;
  invoiceNumber?: string | null;
  amountText?: string | null;
  note?: string | null;
  /** Written by the server with the upload row: the stored PDF is locked and needs the warning. */
  pdfLocked?: boolean;
  /** Written by the server: the stored PDF was cleaned, with what was taken out and the signature mark. */
  pdfCleaned?: boolean;
  pdfCleanedItems?: string[];
  pdfCleanedSigned?: boolean;
}


/** Oldest first, the way they arrived; rows the server did not finish writing are left out. */
export function pendingVendorUploads(rows: ReadonlyArray<Record<string, unknown>>): VendorUploadRow[] {
  return rows
    .filter(row => typeof row.id === 'string' && row.id !== '' && typeof row.vendorId === 'string' && row.vendorId !== '' && row.status === 'pending')
    .map(row => ({
      id: String(row.id),
      vendorId: String(row.vendorId),
      reference: String(row.reference ?? ''),
      documentId: typeof row.documentId === 'string' ? row.documentId : undefined,
      fileName: String(row.fileName ?? ''),
      receivedAt: String(row.receivedAt ?? ''),
      invoiceNumber: typeof row.invoiceNumber === 'string' ? row.invoiceNumber : null,
      amountText: typeof row.amountText === 'string' ? row.amountText : null,
      note: typeof row.note === 'string' ? row.note : null,
      pdfLocked: row.pdfLocked === true,
      pdfCleaned: row.pdfCleaned === true,
      pdfCleanedItems: Array.isArray(row.pdfCleanedItems) ? row.pdfCleanedItems.filter((item): item is string => typeof item === 'string') : [],
      pdfCleanedSigned: row.pdfCleanedSigned === true,
    }))
    .sort((a, b) => (a.receivedAt < b.receivedAt ? -1 : a.receivedAt > b.receivedAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

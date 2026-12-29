export interface ReceiptFollowUpRow {
  attachmentId: string;
  billId: string;
  billNumber: string;
  vendorName: string;
  receiptName: string;
  receivedAt: string;
  ageDays: number;
  amountCents: number | null;
  currency: string | null;
  bankStatus: 'unmatched' | 'not-checked';
  /** Server-read mark: the stored PDF is locked and needs the warning. */
  pdfLocked?: boolean;
  /** Server-read SF-49 marks: the stored PDF was cleaned, what was taken out, and whether a signature no longer counts. */
  pdfCleaned?: boolean;
  pdfCleanedItems?: string[];
  pdfCleanedSigned?: boolean;
}

import type { Attachment } from './attachments';

export interface ReceiptFollowUpResult {
  rows: ReceiptFollowUpRow[];
  complete: {
    receipts: boolean;
    bills: boolean;
    allocations: boolean;
    payments: boolean;
    bankLines: boolean;
  };
  truncated: boolean;
  /** True when more eligible rows existed than the response can safely return. */
  rowLimitReached: boolean;
  cutoffAt: string;
  asOf: string;
}

/** A server-list row is only a pointer; only render the file after the RLS read matches this exact bill and book. */
export function receiptDocumentMatches(data: unknown, workspaceId: string, row: ReceiptFollowUpRow): data is Omit<Attachment, 'id'> {
  if (!data || typeof data !== 'object') return false;
  const document = data as Partial<Attachment>;
  return document.workspaceId === workspaceId
    && document.linkedCollection === 'bills'
    && document.linkedId === row.billId
    && typeof document.uid === 'string'
    && typeof document.name === 'string'
    && document.name.length > 0
    && typeof document.createdAt === 'string'
    && typeof document.fileUrl === 'string'
    && document.fileUrl.length > 0;
}

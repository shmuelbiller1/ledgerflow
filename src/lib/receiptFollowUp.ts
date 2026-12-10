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
  cutoffAt: string;
  asOf: string;
}

/** A server-list row is only a pointer; only render the file after the RLS read matches this exact bill and book. */
export function receiptDocumentMatches(data: unknown, workspaceId: string, row: ReceiptFollowUpRow): boolean {
  if (!data || typeof data !== 'object') return false;
  const document = data as Partial<Attachment>;
  return document.workspaceId === workspaceId
    && document.linkedCollection === 'bills'
    && document.linkedId === row.billId
    && typeof document.fileUrl === 'string'
    && document.fileUrl.length > 0;
}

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

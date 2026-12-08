import { runNamedCommand } from './commandByName';
import { guestRows, guestSession, writeGuestBatch } from './db/guestDatabase';
import type { Bill } from '../types';

export interface EmailReceiptFile {
  name: string;
  fileUrl: string;
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg' | 'image/webp';
  sizeBytes: number;
  ocrText?: string;
  messageId?: string;
}

/** One attachment is one atomic save. Stable identity also survives closing and re-importing the email. */
export async function stageEmailReceiptDraft(workspaceId: string, bill: Partial<Bill>, receipt: EmailReceiptFile): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([receipt.messageId || '', receipt.fileUrl]));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  const id = `email-${digest}`;
  const session = guestSession();
  if (session) {
    // The offline sample has a single atomic batch too, not three independently fallible writes.
    if (guestRows('bills').some(row => row.id === id)) return id;
    const receiptId = `${id}-receipt`;
    const now = new Date().toISOString();
    writeGuestBatch([
      { op: 'set', table: 'bills', id, data: { ...bill, id, workspaceId, status: 'draft',
        metadata: { ...(bill.metadata || {}), receiptDocId: receiptId }, createdAt: now } },
      { op: 'set', table: 'documents', id: receiptId, data: { ...receipt, id: receiptId, workspaceId,
        source: 'email-inbox', linkedCollection: 'bills', linkedId: id, createdAt: now } },
    ], session);
    return id;
  }
  const result = await runNamedCommand<{ documentId: string }>('bill.create', {
    bill, emailReceipt: receipt,
  }, { workspaceId, operationId: `email-receipt-${digest}` });
  if (!result.documentId) throw new Error('The receipt draft save did not return its identity.');
  return result.documentId;
}

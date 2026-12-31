import React, { useMemo } from 'react';
import { ArrowRight } from 'lucide-react';
import type { BillApprovalInboxRow } from '../../lib/billApproval';
import { formatCurrency, formatDate } from '../../lib/utils';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useLedgerStore } from '../../stores/useLedgerStore';

type PurchaseText = (key: string, fallback: string) => string;

/**
 * P-2: the approvals inbox on the Purchases page — every bill waiting for an owner's or an accountant's
 * decision, oldest request first, with the vendor, the amount and who asked. Opening a row goes to the
 * bill page, where the decision is made (P-1). Shown only to someone who may decide; the rows come from
 * `billApprovalInbox` (src/lib/billApproval.ts).
 */
export interface BillApprovalsInboxProps {
  rows: BillApprovalInboxRow[];
  purchasesText: PurchaseText;
  actorUid: string;
  actorEmail: string;
  onOpen: (billId: string) => void;
}

export function BillApprovalsInbox({ rows, purchasesText, actorUid, actorEmail, onOpen }: BillApprovalsInboxProps) {
  const heading = purchasesText('inbox.heading', 'Bills waiting for your approval');
  return (
    <section aria-label={heading} data-testid="bill-approvals-inbox"
      className="p-3 sm:p-4 rounded-xl border border-[var(--warn-line)] dark:border-[var(--warn-line)] bg-[var(--warn-soft)] space-y-2">
      <h2 className="text-sm font-bold text-[var(--text)]">{heading} ({rows.length})</h2>
      {rows.length === 0
        ? <p className="text-xs text-[var(--muted)]">{purchasesText('inbox.empty', 'Nothing is waiting for approval. Bills over the approval limit appear here until someone decides them.')}</p>
        : <InboxRows rows={rows} purchasesText={purchasesText} actorUid={actorUid} actorEmail={actorEmail} onOpen={onOpen} />}
    </section>
  );
}

/** The rows; split out so the audit trail (for who asked) loads only when something is waiting. */
function InboxRows({ rows, purchasesText, actorUid, actorEmail, onOpen }: BillApprovalsInboxProps) {
  useLedgerCollections('auditLogs');
  const auditLogs = useLedgerStore(s => s.auditLogs);
  // the approval record keeps uids; the names come from this workspace's own audit trail (as on the bill page)
  const people = useMemo(() => {
    const map = new Map<string, string>();
    for (const log of auditLogs || []) {
      const uid = String(log.uid || '');
      const label = String(log.email || log.userEmail || '');
      if (uid && label && !map.has(uid)) map.set(uid, label);
    }
    return map;
  }, [auditLogs]);
  const nameOf = (uid?: string) => {
    if (!uid) return purchasesText('inbox.askedUnknown', 'not recorded');
    if (uid === actorUid) return actorEmail || purchasesText('inbox.you', 'you');
    return people.get(uid) || uid;
  };
  return (
    <ul className="divide-y border-[var(--warn-line)] dark:border-[var(--warn-line)]">
      {rows.map(row => {
        const label = row.number || row.id.slice(0, 8).toUpperCase();
        const amount = formatCurrency(row.amountCents, row.currency);
        return (
          <li key={row.id}>
            <button type="button" onClick={() => onOpen(row.id)}
              aria-label={purchasesText('inbox.open', 'Open bill {n} to decide it').replace('{n}', label)}
              className="w-full min-h-11 py-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-start rounded-lg hover:bg-[var(--warn-soft)] dark:hover:bg-[var(--warn)]/30">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-[var(--text)]"><bdi>{row.vendorName || purchasesText('fallback.unknownVendor', 'Unknown Vendor')}</bdi> · <bdi>{label}</bdi></span>
                <span className="block text-xs text-[var(--muted)]">
                  {purchasesText('inbox.askedBy', 'Asked by')} <bdi>{nameOf(row.requestedBy)}</bdi>
                  {row.requestedAt ? <> · {formatDate(row.requestedAt.slice(0, 10))}</> : null}
                </span>
              </span>
              <span className="font-mono font-bold tabular-nums text-sm text-[var(--text)]">{amount}</span>
              <ArrowRight aria-hidden="true" size={14} className="text-[var(--muted)] rtl:rotate-180" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export default BillApprovalsInbox;

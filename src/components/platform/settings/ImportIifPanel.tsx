/**
 * E-29/E-54: the IIF file panel — the counts the file was read into, the rows that were not
 * imported (with reason), and the transactions section that reviews and posts the file's
 * TRNS/SPL/ENDTRNS groups before anything is saved.
 */
import React from 'react';
import type { ImportKind } from '../../../lib/recordImport';
import type { IifReadResult } from '../../../lib/iifImport';
import ImportIifClasses from './ImportIifClasses';
import ImportIifTransactions from './ImportIifTransactions';

interface ImportIifPanelProps {
  iif: IifReadResult;
  kind: ImportKind;
  table: string[][];
  workspaceId: string;
  userId?: string;
}

export default function ImportIifPanel({ iif, kind, table, workspaceId, userId }: ImportIifPanelProps) {
  return (
    <>
      <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-1" role="status">
        <p className="text-xs text-[var(--text)]">
          IIF read: <strong>{iif.counts.accounts}</strong> accounts · <strong>{iif.counts.customers}</strong> customers ·{' '}
          <strong>{iif.counts.vendors}</strong> vendors · <strong>{iif.counts.items}</strong> items.
        </p>
        {iif.counts[kind] > 0 && table.length === 0 && (
          <p className="text-xs text-[var(--muted)]">This section was processed. Choose another section or file.</p>
        )}
        {iif.transactions.length > 0 && (
          <p className="text-xs text-[var(--muted)]">
            This file also holds <strong>{iif.transactions.length}</strong> transaction{iif.transactions.length === 1 ? '' : 's'} (journals, invoices, bills or payments) — review and import them in the Transactions section below. The lists import never posts transactions.
          </p>
        )}
        {iif.unknownSections.length > 0 && (
          <p className="text-xs text-[var(--muted)]">Not imported (sections this import does not handle): {iif.unknownSections.join(', ')}.</p>
        )}
        {iif.skipped.length > 0 && (
          <ul className="text-xs text-[var(--neg)] space-y-0.5" aria-label="IIF rows that were not imported">
            {iif.skipped.map(entry => (
              <li key={`iif-${entry.line}-${entry.type}`}>Line {entry.line} ({entry.type}): {entry.reason}</li>
            ))}
          </ul>
        )}
      </div>
      <ImportIifClasses workspaceId={workspaceId} classes={iif.classes} />
      <ImportIifTransactions workspaceId={workspaceId} userId={userId} iif={iif} />
    </>
  );
}

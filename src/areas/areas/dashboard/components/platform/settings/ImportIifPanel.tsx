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
import { settingsImportWords } from '../../../locales/areas/settings-import';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';

interface ImportIifPanelProps {
  iif: IifReadResult;
  kind: ImportKind;
  table: string[][];
  workspaceId: string;
  userId?: string;
}

export default function ImportIifPanel({ iif, kind, table, workspaceId, userId }: ImportIifPanelProps) {
  const t = useArea(settingsImportWords);
  return (
    <>
      <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-1" role="status">
        <p className="text-xs text-[var(--text)]">
          {fillNodes(t('importIifPanel.iifReadAccountsCustomersVendors'), { accounts: <strong>{iif.counts.accounts}</strong>, customers: <strong>{iif.counts.customers}</strong>, vendors: <strong>{iif.counts.vendors}</strong>, items: <strong>{iif.counts.items}</strong> })}
        </p>
        {iif.counts[kind] > 0 && table.length === 0 && (
          <p className="text-xs text-[var(--muted)]">{t('importIifPanel.sectionWasProcessedChooseAnother')}</p>
        )}
        {iif.transactions.length > 0 && (
          <p className="text-xs text-[var(--muted)]">
            {iif.transactions.length === 1 ? t('importIifPanel.fileAlsoHolds1Transaction') : fillNodes(t('importIifPanel.fileAlsoHoldsTransactionsJournals'), { count: <strong>{iif.transactions.length}</strong> })}
          </p>
        )}
        {iif.unknownSections.length > 0 && (
          <p className="text-xs text-[var(--muted)]">{t('importIifPanel.notImportedSectionsImportDoes', { unknownSections: iif.unknownSections.join(', ') })}</p>
        )}
        {iif.skipped.length > 0 && (
          <ul className="text-xs text-[var(--neg)] space-y-0.5" aria-label={t('importIifPanel.iifRowsWereNotImported')}>
            {iif.skipped.map(entry => (
              <li key={`iif-${entry.line}-${entry.type}`}>{t('importIifPanel.line', { line: entry.line, type: entry.type, reason: entry.reason })}</li>
            ))}
          </ul>
        )}
      </div>
      <ImportIifClasses workspaceId={workspaceId} classes={iif.classes} />
      <ImportIifTransactions workspaceId={workspaceId} userId={userId} iif={iif} />
    </>
  );
}

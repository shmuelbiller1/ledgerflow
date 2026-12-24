import React, { useRef } from 'react';
import { createPortal } from 'react-dom';
import { useDialog } from '../../hooks/useDialog';
import type { ScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { LoadingState } from '../ui/LoadingState';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';

/** A transaction deep link keeps its detail surface open while the on-demand entries arrive.
 * A failed read is not an absent record; a capped list is not an authoritative "not found".
 */
export function TransactionRecordLoadDialog({ id, health, capped, current = true, direct, onClose }: {
  id: string;
  health: ScreenDataHealth;
  capped: boolean;
  current?: boolean;
  direct?: { status: 'idle' | 'loading' | 'found' | 'missing' | 'error'; retry: () => void };
  onClose: () => void;
}) {
  const t = useArea(ledgerWords);
  const { dialogProps, titleId } = useDialog(onClose);
  const closeRef = useRef<HTMLButtonElement>(null);
  const failedList = health.failedKeys.includes('transactions');
  const failedDirect = direct?.status === 'error';
  const loading = !current || health.loadingKeys.includes('transactions') || direct?.status === 'loading';
  const missing = direct?.status === 'missing';
  const title = !current ? t('transactionRecordLoadDialog.loadingTransaction') : failedList || failedDirect ? t('transactionRecordLoadDialog.transactionUnavailable') : loading ? t('transactionRecordLoadDialog.loadingTransaction') : capped && !missing ? t('transactionRecordLoadDialog.transactionNotLoadedEntries') : t('transactionRecordLoadDialog.transactionNotFound');

  return createPortal(
    <div {...dialogProps} className="fixed inset-0 z-[210] flex items-center justify-center p-4">
      <div aria-hidden="true" className="absolute inset-0 bg-[var(--surface)]/70" />
      <div className="relative w-full max-w-xl max-h-[90dvh] overflow-y-auto rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 sm:p-6 shadow-2xl space-y-4 text-[var(--text)]">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-bold">{title}</h2>
            <p className="mt-1 text-xs text-[var(--muted)] break-all">{fillNodes(t('transactionRecordLoadDialog.entryId'), { id: <bdi>{id}</bdi> })}</p>
          </div>
          <button type="button" ref={closeRef} onClick={onClose} aria-label={t('transactionRecordLoadDialog.closeTransactionDetails')}
            className="min-h-11 min-w-11 rounded-lg border border-[var(--line)] text-sm hover:bg-[var(--panel)]">{t('journalEntryModal.close')}</button>
        </div>
        {current && failedList ? <ScreenDataNotice failedKeys={health.failedKeys} message={health.message} what={t('transactionRecordLoadDialog.transaction')}
          onRetry={() => { health.retry(); closeRef.current?.focus(); }} />
          : current && failedDirect ? <div role="status"><p>{t('transactionRecordLoadDialog.entryCouldNotBeChecked')}</p><button type="button" onClick={() => { direct?.retry(); closeRef.current?.focus(); }}>{t('chartOfAccountsView.tryAgain')}</button></div>
          : loading ? <LoadingState what={t('transactionRecordLoadDialog.transaction2')} rows={2} />
            : <p className="text-sm text-[var(--muted)]">{capped && !missing ? t('transactionRecordLoadDialog.onlyPartLedgerLoadedEntry') : t('transactionRecordLoadDialog.entryMayHaveBeenDeleted')}</p>}
      </div>
    </div>,
    document.body,
  );
}

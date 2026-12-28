import { LinkedRecordBoundary } from '../common/LinkedRecordPage';
import React from 'react';
import { useReconciliationModel } from '../../areas/banking/ui/useReconciliationModel';
import { ReconciliationView } from '../../areas/banking/ui/ReconciliationView';
import { BankMatchesPanel } from '../../areas/banking/ui/BankMatchesPanel';
import ReturnedLinesPanel from '../../areas/sales/ui/ReturnedLinesPanel';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { reconcileWords } from '../../locales/areas/reconcile';
import { useArea } from '../../locales/useArea';

function Reconciliation() {
  const t = useArea(reconcileWords);
  const model = useReconciliationModel();
  // A-235: matching reads entries, accounts and the bank feed (not saved reconciliations). When one of
  // them did not arrive, say so above the screen instead of showing an empty match list.
  const dataHealth = useScreenDataHealth(['transactions', 'accounts', 'bankLines']);
  return (
    // keeps ReconciliationView a growing flex child, so its match panes stay bounded and scroll inside
    <div className="flex min-h-0 flex-1 flex-col h-full">
      {/* only when something failed: a permanently padded block would move the screen down */}
      {dataHealth.failedKeys.length > 0 && (
        <div className="px-4 pt-4 sm:px-6 lg:px-8">
          <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={t('reconciliation.reconciliation')} />
        </div>
      )}
      <BankMatchesPanel onChoose={line => model.setBankLineAction({ mode: 'pay', line })}
        onShow={id => { model.setViewMode('pending'); model.setSelectedBankId(id); }} />
      <ReturnedLinesPanel />
      <ReconciliationView {...model} />
    </div>
  );
}

export default function ReconciliationScreen() {
  return <LinkedRecordBoundary types={['reconciliation']}><Reconciliation /></LinkedRecordBoundary>;
}

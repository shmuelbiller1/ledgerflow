import { openBooksCurrency } from '../../lib/currencyMinorUnits';
import { useDialog } from '../../hooks/useDialog';
import { ModalShell } from '../ui/ModalShell';
import React, { useEffect, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { X, Activity, CheckCircle2, AlertTriangle, ShieldCheck, RefreshCw } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { buildHealthCheckReport, type HealthCheckReport } from '../../lib/ledgerHealthCheck';
import { useTimeout } from '../../hooks/useTimeout';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { systemWords } from '../../locales/areas/system';
import { useArea } from '../../locales/useArea';

interface HealthCheckModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function HealthCheckModal({ isOpen, onClose }: HealthCheckModalProps) {
  const t = useArea(systemWords);
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(onClose, isOpen);
  const transactions = useLedgerStore(s => s.transactions);
  useLedgerStore(s => s.accounts);
  const bankLines = useLedgerStore(s => s.bankLines);
  useLedgerCollections('bankLines');
  useAuthStore(s => s.currentWorkspaceId);
  useAuthStore(s => s.workspaces);
  

  const [isScanning, setIsScanning] = useState(false);
  const [report, setReport] = useState<HealthCheckReport | null>(null);
  const { setSafeTimeout } = useTimeout();

  useEffect(() => {
    if (!isOpen) return;

    const startTimer = setTimeout(() => {
      setIsScanning(true);
    }, 0);
    const timer = setTimeout(() => {
      setReport(buildHealthCheckReport(transactions, bankLines, openBooksCurrency()));
      setIsScanning(false);
    }, 1500);

    return () => {
      clearTimeout(startTimer);
      clearTimeout(timer);
    };
  }, [isOpen, transactions, bankLines]);

  const handleManualScan = () => {
    setIsScanning(true);
    setReport(null);
    setSafeTimeout(() => {
      setReport(buildHealthCheckReport(transactions, bankLines, openBooksCurrency()));
      setIsScanning(false);
    }, 1500);
  };

  if (!isOpen) return null;

  return (
    <AnimatePresence>
      <ModalShell dialogProps={overlayDialogProps} onClose={onClose} layer="z-50"
        backdropClassName="absolute inset-0 bg-[var(--surface)]/40 backdrop-blur-sm"
        panelClassName="bg-[var(--panel)] rounded-2xl shadow-xl w-full max-w-2xl z-10 overflow-hidden flex flex-col max-h-[90vh]">
          <div className="p-6 border-b border-[var(--line)] flex items-center justify-between bg-[var(--surface)]">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-[var(--brass-soft)] text-[var(--brass-text)] rounded-xl flex items-center justify-center">
                <Activity aria-hidden="true" size={20} />
              </div>
              <div>
                <h2 id={overlayTitleId} className="text-xl font-bold text-[var(--text)]">{t('healthCheckModal.ledgerHealthCheck')}</h2>
                <p className="text-sm text-[var(--muted)]">{t('healthCheckModal.myBooksRight')}</p>
              </div>
            </div>
            <button aria-label={t('healthCheckModal.closeHealthCheckDialog')} onClick={onClose} className="p-2 text-[var(--muted)] hover:text-[var(--muted)] rounded-lg transition-colors hover:bg-[var(--elevated)]/50">
              <X aria-hidden="true" size={20} />
            </button>
          </div>

          <div className="p-6 overflow-y-auto flex-1">
            {isScanning ? (
              <div className="flex flex-col items-center justify-center py-12 space-y-6">
                <div className="relative">
                  <div className="w-16 h-16 border-4 border-[var(--line)] border-t-indigo-600 rounded-full animate-spin" />
                  <div className="absolute inset-0 flex items-center justify-center">
                    <ShieldCheck aria-hidden="true" className="w-6 h-6 text-[var(--brass-text)]" />
                  </div>
                </div>
                <div className="text-center">
                  <h3 className="text-lg font-medium text-[var(--text)]">{t('healthCheckModal.scanningLedgers')}</h3>
                  <p className="text-[var(--muted)] mt-1">{t('healthCheckModal.running12ValidationRulesAcross')}</p>
                </div>
              </div>
            ) : report ? (
              <div className="space-y-6">
                
                <div className="flex items-center justify-center p-6 bg-[var(--surface)] rounded-2xl border border-[var(--line)]">
                  <div className="text-center">
                    <div className="text-5xl font-bold text-[var(--text)] flex items-baseline justify-center gap-1">
                      {report.score}
                      <span className="text-xl text-[var(--muted)]">/ 100</span>
                    </div>
                    <p className="text-sm font-medium text-[var(--muted)] mt-2 uppercase tracking-wider">{t('healthCheckModal.healthScore')}</p>
                  </div>
                </div>

                <div className="space-y-3">
                  {report.results.map((r) => (
                    <div key={r.id} className="p-4 rounded-xl border border-[var(--line)] bg-[var(--panel)] flex items-start gap-4">
                      <div className="mt-0.5">
                        {r.status === 'pass' && <CheckCircle2 aria-hidden="true" className="text-[var(--pos)]" size={20} />}
                        {r.status === 'warn' && <AlertTriangle aria-hidden="true" className="text-[var(--warn)]" size={20} />}
                        {r.status === 'fail' && <AlertTriangle aria-hidden="true" className="text-[var(--neg)]" size={20} />}
                      </div>
                      <div className="flex-1">
                        <h4 className="font-semibold text-[var(--text)] text-sm">{r.title}</h4>
                        <p className="text-[var(--muted)] text-sm mt-1 leading-relaxed">
                          {r.message}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>

                {report.score < 100 && (
                  <div className="p-4 bg-[var(--brass-soft)] border border-[var(--brass-line)] rounded-xl flex gap-3">
                    <RefreshCw aria-hidden="true" className="text-[var(--brass-text)] shrink-0 mt-0.5" size={20} />
                    <div>
                      <h4 className="text-sm font-bold text-[var(--brass-text)]">{t('healthCheckModal.recommendation')}</h4>
                      <p className="text-sm text-[var(--brass-text)] mt-1">
                        {t('healthCheckModal.headOverInboxClearYour')}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </div>
          
          <div className="p-6 border-t border-[var(--line)] bg-[var(--surface)] flex justify-end gap-3">
            <button onClick={onClose} className="px-5 py-2 text-[var(--muted)] font-medium hover:bg-[var(--elevated)]/50 rounded-lg transition-colors">
              {t('healthCheckModal.close')}
            </button>
            <button 
              onClick={handleManualScan}
              disabled={isScanning}
              className="px-5 py-2 bg-[var(--brass)] text-[var(--on-brass)] font-medium hover:bg-[var(--brass-hover)] rounded-lg transition-colors shadow-sm disabled:opacity-50"
            >
              {t('healthCheckModal.runAgain')}
            </button>
          </div>
      </ModalShell>
    </AnimatePresence>
  );
}

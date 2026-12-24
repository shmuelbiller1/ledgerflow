import { useDialog } from '../../hooks/useDialog';
import React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  X, 
  Terminal,
  Layers,
  Activity
} from 'lucide-react';
import ArchitectureMonitor from './ArchitectureMonitor';
import { useAuditTelemetry } from '../../hooks/useAuditTelemetry';

import { BRAND_NAME } from '../../config/brand';
import { adminWords } from '../../locales/areas/admin';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
export default function SystemArchitecture({ isOpen, onClose, transactions, accounts }: { isOpen: boolean; onClose: () => void; transactions?: import("../../types").Transaction[]; accounts: import("../../types").ChartAccount[] }) {
  const t = useArea(adminWords);
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(onClose, isOpen);
  const telemetry = useAuditTelemetry(transactions!, accounts);

  return (
    <AnimatePresence>
      {isOpen && (
        <div {...overlayDialogProps} className="fixed inset-0 z-[160] flex items-center justify-center p-4">
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-black/60 backdrop-blur-md"
          />

          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="relative w-full max-w-2xl bg-[var(--ink)] rounded-xl border border-[var(--line)] shadow-2xl overflow-y-auto custom-scrollbar p-12"
          >
            <div className="flex items-center justify-between mb-12">
               <div className="flex items-center gap-4">
                 <div className="w-12 h-12 bg-[var(--surface)] text-[var(--faint)] rounded-xl flex items-center justify-center shadow-2xl shadow-ledger-ink/20 transform -rotate-1">
                    <Layers size={24} />
                  </div>
                  <div>
                    <h2 id={overlayTitleId} className="text-2xl font-bold text-[var(--text)] tracking-tight">{t('systemArchitecture.systemArchitecture')}</h2>
                    <p className="text-xs text-[var(--muted)] font-bold uppercase tracking-widest mt-1">{t('systemArchitecture.highLevelDeterministicDataFlow')}</p>
                  </div>
               </div>
               <button aria-label={t('systemArchitecture.close')} onClick={onClose} className="p-2 hover:bg-[var(--elevated)] rounded-full transition-all"><X size={20} /></button>
            </div>

            <ArchitectureMonitor layerStatus={telemetry.layerStatus} />

            <div className="mt-12 p-4 md:p-8 bg-[var(--surface)] rounded-xl text-[var(--faint)] space-y-6 relative overflow-hidden">
               <div className="absolute top-0 right-0 p-4 md:p-8 opacity-5">
                  <Terminal size={120} />
               </div>
               <div className="flex items-start gap-4 relative z-10">
                  <Terminal size={18} className="text-[var(--pos)] mt-1" />
                  <div>
                     <h3 className="text-[var(--faint)] text-xs font-medium uppercase tracking-wider mb-2">{t('systemArchitecture.analyticalSummary')}</h3>
                     <p className="text-xs leading-relaxed text-[var(--faint)]">
                        {fillNodes(t('systemArchitecture.dataPipelineImplementsProtocolEvery'), { product: BRAND_NAME, deterministicIntelligenc: <span className="text-[var(--text)] font-bold italic">{t('systemArchitecture.deterministicIntelligence')}</span> })}
                     </p>
                  </div>
               </div>
               <div className="flex items-center gap-4 pt-4 border-t border-[var(--line)] relative z-10">
                  <div className="flex -space-x-2">
                     {[1,2,3].map(dot => (
                        <div key={dot} className="w-6 h-6 rounded-full border-2 border-[var(--line)] bg-[var(--surface)] flex items-center justify-center">
                           <Activity size={10} className="text-[var(--pos)]" />
                        </div>
                     ))}
                  </div>
                  <span className="text-xs font-bold uppercase tracking-widest text-[var(--muted)]">{t('systemArchitecture.allNodesCertifiedSigned')}</span>
               </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

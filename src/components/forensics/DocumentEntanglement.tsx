import { useDialog } from '../../hooks/useDialog';
import React from 'react';
import { motion } from 'motion/react';
import { FileText, CheckCircle2, ArrowRight, Tag, DollarSign, Calendar, Building2, ShieldCheck } from 'lucide-react';
import { cn, formatCurrency, formatDate } from '../../lib/utils';
import { safeEmbeddedDocumentUrl } from '../../lib/documentUrl';
import { forensicsWords } from '../../locales/areas/forensics';
import { useArea } from '../../locales/useArea';

interface DocumentEntanglementProps {
  isOpen: boolean;
  onClose: () => void;
  receiptUrl?: string;
  parsedData?: {
    vendorName: string;
    date: string;
    totalAmountCents: number;
    taxAmountCents: number;
    currency: string;
    lineItems: Array<{
      description: string;
      amountCents: number;
      categorySuggestion: string;
    }>;
    confidenceScore: number;
  };
  onVerify: () => void;
}

export default function DocumentEntanglement({ isOpen, onClose, receiptUrl, parsedData, onVerify }: DocumentEntanglementProps) {
  const t = useArea(forensicsWords);
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(onClose, isOpen);
  if (!isOpen) return null;
  if (!parsedData) return null;

  const safeReceiptUrl = safeEmbeddedDocumentUrl(receiptUrl);

  const lineOccurrences = new Map<string, number>();
  const keyedLineItems = parsedData.lineItems.map(item => {
    const content = JSON.stringify([item.description, item.amountCents, item.categorySuggestion]);
    const occurrence = lineOccurrences.get(content) || 0;
    lineOccurrences.set(content, occurrence + 1);
    return { item, key: JSON.stringify([content, occurrence]) };
  });

  return (
    <div {...overlayDialogProps} className="fixed inset-0 z-[300] flex items-center justify-center p-4 md:p-4 md:p-10">
      <h2 id={overlayTitleId} className="sr-only">{t('documentEntanglement.receiptEntrySideSide')}</h2>
      <motion.div 
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        className="absolute inset-0 bg-[var(--surface)]/80 backdrop-blur-xl"
      />
      
      <motion.div
        initial={{ opacity: 0, scale: 0.9, y: 40 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.9, y: 40 }}
        className="relative w-full max-w-7xl h-[85dvh] bg-[var(--surface)] rounded-[48px] shadow-2xl border border-[var(--line)] overflow-hidden flex flex-col md:flex-row"
      >
        {/* Left Side: Receipt Image */}
        <div className="flex-1 bg-[var(--surface)] relative overflow-hidden flex items-center justify-center p-4 md:p-8">
          {safeReceiptUrl ? (
            <img 
              src={safeReceiptUrl} 
              alt={t('documentEntanglement.receipt')} 
              className="max-w-full max-h-full object-contain shadow-2xl rounded-lg"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="flex flex-col items-center gap-4 text-[var(--faint)]">
              <FileText size={64} strokeWidth={1} />
              <p className="font-bold">{t('documentEntanglement.noImageAvailable')}</p>
            </div>
          )}
          
          <div className="absolute top-8 left-8 bg-[var(--surface)]/80 backdrop-blur-md text-[var(--text)] px-4 py-2 rounded-full text-xs font-medium uppercase tracking-wider flex items-center gap-2">
            <div className="w-2 h-2 bg-[var(--pos)]/10 rounded-full animate-pulse" />
            {t('documentEntanglement.originalDocument')}
          </div>
        </div>

        {/* Right Side: AI Verification */}
        <div className="w-full md:w-[480px] flex flex-col bg-[var(--surface)] border-l border-[var(--line)]">
          <div className="p-4 md:p-10 border-b border-[var(--line)]">
            <div className="flex items-center justify-between mb-8">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-[var(--contrast-bg)] rounded-xl flex items-center justify-center text-[var(--contrast-fg)]">
                  <CheckCircle2 size={20} />
                </div>
                <h2 className="text-2xl font-black text-[var(--text)] tracking-tight">{t('documentEntanglement.aiVerification')}</h2>
              </div>
              <div className={cn(
                "px-3 py-1.5 rounded-full text-xs font-medium uppercase tracking-wider border",
                parsedData.confidenceScore > 0.9 ? "bg-[var(--pos)]/10 text-[var(--pos)] border-[var(--pos)]/30" : "bg-[var(--warn-soft)] text-[var(--warn)] border-[var(--warn-line)]"
              )}>
                {t('documentEntanglement.confidence', { confidenceScore: Math.round(parsedData.confidenceScore * 100) })}
              </div>
            </div>

            <div className="space-y-6">
              <div className="flex items-center gap-4 p-4 bg-[var(--ink)] rounded-xl border border-[var(--line)]">
                <Building2 className="text-[var(--faint)]" size={20} />
                <div>
                  <p className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('documentEntanglement.vendor')}</p>
                  <p className="font-bold text-[var(--text)]">{parsedData.vendorName}</p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="flex items-center gap-4 p-4 bg-[var(--ink)] rounded-xl border border-[var(--line)]">
                  <Calendar className="text-[var(--faint)]" size={20} />
                  <div>
                    <p className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('documentEntanglement.date')}</p>
                    <p className="font-bold text-[var(--text)]">{formatDate(parsedData.date)}</p>
                  </div>
                </div>
                <div className="flex items-center gap-4 p-4 bg-[var(--ink)] rounded-xl border border-[var(--line)]">
                  <DollarSign className="text-[var(--faint)]" size={20} />
                  <div>
                    <p className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('documentEntanglement.total')}</p>
                    <p className="font-bold text-[var(--text)] tabular-nums">{formatCurrency(parsedData.totalAmountCents, parsedData.currency)}</p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 md:p-10 space-y-6">
            <h3 className="text-xs font-black text-[var(--faint)] uppercase tracking-widest">{t('documentEntanglement.lineItemSplits')}</h3>
            <div className="space-y-3">
              {keyedLineItems.map(({ item, key }) => (
                <div key={key} className="group p-4 bg-[var(--surface)] border border-[var(--line)] rounded-xl hover:border-[var(--line)] transition-all">
                  <div className="flex justify-between items-start mb-2">
                    <p className="font-bold text-[var(--text)] text-sm leading-tight">{item.description}</p>
                    <p className="font-mono font-bold text-[var(--text)] tabular-nums">{formatCurrency(item.amountCents, parsedData.currency)}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Tag size={12} className="text-[var(--faint)]" />
                    <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{item.categorySuggestion}</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="p-6 bg-[var(--pos)]/10 border border-[var(--pos)]/30 rounded-xl space-y-2">
              <div className="flex items-center gap-2 text-[var(--pos)]">
                <ShieldCheck size={16} />
                <span className="text-xs font-medium uppercase tracking-wider">{t('documentEntanglement.taxDetected')}</span>
              </div>
              <p className="text-sm text-[var(--pos)] font-medium tabular-nums">
                {t('documentEntanglement.aiIdentifiedSalesTaxTax', { amount: formatCurrency(parsedData.taxAmountCents, parsedData.currency) })}
              </p>
            </div>
          </div>

          <div className="p-4 md:p-10 bg-[var(--ink)] border-t border-[var(--line)] flex gap-4">
            <button 
              onClick={onClose}
              className="flex-1 py-4 bg-[var(--surface)] text-[var(--muted)] rounded-xl font-black hover:bg-[var(--surface)] transition-all border border-[var(--line)]"
             aria-label={t('documentEntanglement.reject')}>
              {t('documentEntanglement.reject')}
            </button>
            <button 
              onClick={onVerify}
              className="flex-1 py-4 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl font-black hover:brightness-95 transition-all shadow-xl shadow-zinc-900/20 flex items-center justify-center gap-2"
             aria-label={t('documentEntanglement.commitLedger')}>
              {t('documentEntanglement.commitLedger')}
              <ArrowRight size={18} />
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}

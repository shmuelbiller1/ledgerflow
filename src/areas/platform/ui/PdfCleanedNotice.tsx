import { AlertTriangle } from 'lucide-react';
import { commonWords } from '../../../locales/areas/common';
import { useArea } from '../../../locales/useArea';

const ITEM_KEYS: Record<string, 'pdfCleaned.script' | 'pdfCleaned.programStart' | 'pdfCleaned.formSend' | 'pdfCleaned.startAction' | 'pdfCleaned.hiddenFile' | 'pdfCleaned.xfaForm'> = {
  script: 'pdfCleaned.script',
  'program-start': 'pdfCleaned.programStart',
  'form-send': 'pdfCleaned.formSend',
  'start-action': 'pdfCleaned.startAction',
  'hidden-file': 'pdfCleaned.hiddenFile',
  'xfa-form': 'pdfCleaned.xfaForm',
};

export interface PdfCleanedMark {
  pdfCleaned?: boolean;
  pdfCleanedItems?: readonly string[];
  pdfCleanedSigned?: boolean;
}

/** The server-read warning for a cleaned PDF: what was taken out, and that a signature no longer counts. */
export default function PdfCleanedNotice({ mark, className = '' }: { mark: PdfCleanedMark; className?: string }) {
  const t = useArea(commonWords);
  if (!mark.pdfCleaned) return null;
  const items = [...new Set((mark.pdfCleanedItems ?? []).map(item => t(ITEM_KEYS[item] ?? 'pdfCleaned.something' as const)))]
    .join(t('pdfCleaned.listSeparator'));
  return (
    <div role="status" className={`flex items-start gap-2 rounded-lg border border-[var(--warn-line)] bg-[var(--warn-soft)] px-3 py-2 text-xs font-semibold text-[var(--warn)] ${className}`}>
      <AlertTriangle aria-hidden="true" size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0 space-y-1">
        <p>{t('pdfCleaned.warning')}</p>
        {items && <p className="font-normal">{t('pdfCleaned.takenOut', { items })}</p>}
        {mark.pdfCleanedSigned && <p className="font-normal">{t('pdfCleaned.signature')}</p>}
      </div>
    </div>
  );
}

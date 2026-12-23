import { runCommand, commandErrorMessage } from '../../lib/runCommand';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { formatCurrency } from '../../lib/utils';
import { financeWords } from '../../locales/areas/finance';
import { useArea } from '../../locales/useArea';

/**
 * Apply open credits automatically (BE-06): every open credit note (vendor credit) of one customer
 * (vendor), or of all, goes to their open invoices (bills), oldest first. Done by the server in one
 * step; nothing is posted (issuing the credit already lowered what is owed).
 */
/** What auto-applying credits answers: the applications it made and their total. */
interface AutoApplyAnswer {
  data?: { applications?: Array<{ documentId: string }>; totalCents?: number };
  message?: string;
}

export default function ApplyCreditsButton({ kind, partyId, className }: { kind: 'customer' | 'vendor'; partyId?: string; className?: string }) {
  const t = useArea(financeWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const currency = useAuthStore(s => s.getCurrentWorkspace()?.currency);
  const role = useCurrentRole();
  const [busy, setBusy] = useState(false);
  if (!workspaceId || role === 'viewer') return null;
  const noun = kind === 'customer' ? t('applyCreditsButton.invoice') : t('applyCreditsButton.bill');

  const run = async () => {
    setBusy(true);
    try {
      const data = await runCommand<AutoApplyAnswer>({
        path: '/api/v1/payments/credits/auto-apply',
        method: 'POST',
        body: { workspaceId, kind, ...(partyId ? { partyId } : {}) },
      });
      const applied = data.data;
      const applications: Array<{ documentId: string }> = applied?.applications || [];
      const documents = new Set(applications.map(a => a.documentId)).size;
      if (documents === 0) toast.info(kind === 'customer' ? t('applyCreditsButton.noOpenCreditsApplyOpen') : t('applyCreditsButton.noOpenCreditsApplyOpen2'));
      else toast.success(kind === 'customer' ? documents === 1 ? t('applyCreditsButton.creditsApplied1Invoice', { amount: formatCurrency(applied?.totalCents || 0, currency) }) : t('applyCreditsButton.creditsAppliedInvoices', { amount: formatCurrency(applied?.totalCents || 0, currency), documents }) : documents === 1 ? t('applyCreditsButton.creditsApplied1Bill', { amount: formatCurrency(applied?.totalCents || 0, currency) }) : t('applyCreditsButton.creditsAppliedBills', { amount: formatCurrency(applied?.totalCents || 0, currency), documents }));
    } catch (err) {
      toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      setBusy(false);
    }
  };

  return (
    <button type="button" disabled={busy} onClick={run} title={kind === 'customer' ? t('applyCreditsButton.useOpenCreditsOpenInvoices') : t('applyCreditsButton.useOpenCreditsOpenBills')}
      className={className || 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line)] text-xs font-semibold text-[var(--text)] hover:border-[var(--brass-line)] disabled:opacity-50'}>
      <Sparkles aria-hidden="true" className="w-3.5 h-3.5" /> {busy ? t('applyCreditsButton.applying') : t('applyCreditsButton.applyOpenCredits')}
    </button>
  );
}

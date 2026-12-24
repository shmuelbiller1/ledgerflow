import { runCommand } from '../../lib/runCommand';
import { useState } from 'react';
import { Mail } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { safeConfirm } from '../../lib/utils';
import { salesWords } from '../../locales/areas/sales';
import { useArea } from '../../locales/useArea';

interface Result { sent: Array<{ name: string }>; skipped: Array<{ name: string; reason: string }>; failed: Array<{ name: string; message: string }> }

/**
 * C-78: what one send covers. Left out, every active customer's whole-account statement for this year
 * (BE-07). The statement screen passes its customer, its period and its entity, so the e-mailed PDF is
 * the statement on screen.
 */
export interface StatementEmailScope {
  customerIds?: string[];
  startDate?: string;
  endDate?: string;
  entity?: string;
}

/**
 * Email statements (BE-07): every active customer with something open gets their statement PDF by
 * email ("statement" template in Settings → Emails). Who was skipped, and why, is listed after.
 */
export default function EmailStatementsButton({ className, scope, label, confirmText }: {
  className?: string;
  scope?: StatementEmailScope;
  /** the button's words (the statement screen passes them in the reader's language) */
  label?: string;
  confirmText?: string;
}) {
  const t = useArea(salesWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const role = useCurrentRole();
  const [busy, setBusy] = useState(false);
  if (!workspaceId || role === 'viewer') return null;

  const run = async () => {
    if (!safeConfirm(confirmText || t('emailStatementsButton.emailStatementEveryActiveCustomer'))) return;
    setBusy(true);
    try {
      const data = await runCommand<Partial<Result>>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/emails/statements`,
        method: 'POST',
        // only the parts given: an empty body is the whole BE-07 run, as before
        body: Object.fromEntries(Object.entries(scope || {}).filter(([, value]) => value !== undefined && value !== '')),
      });
      const sent = data.sent || [];
      toast.success(sent.length ? (sent.length === 1 ? t('emailStatementsButton.1StatementEmailed') : t('emailStatementsButton.statementsEmailed', { count: sent.length })) : t('emailStatementsButton.noStatementsSend'),
        data.skipped?.length ? { description: t('emailStatementsButton.notSent', { skipped: data.skipped.map(s => `${s.name} (${s.reason})`).join('; ') }) } : undefined);
      for (const f of data.failed || []) toast.error(`${f.name}: ${f.message}`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button type="button" disabled={busy} onClick={run}
      className={className || 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line)] text-xs font-semibold text-[var(--text)] hover:border-[var(--brass-line)] disabled:opacity-50'}>
      <Mail aria-hidden="true" className="w-3.5 h-3.5" /> {busy ? t('emailStatementsButton.sending') : label || t('emailStatementsButton.emailStatements')}
    </button>
  );
}

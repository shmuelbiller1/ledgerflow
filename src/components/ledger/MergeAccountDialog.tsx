import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { useAuthStore } from '../../stores/useAuthStore';
import { describeChanges, mergeProblem } from '../../lib/accountMerge';
import type { ChartAccount } from '../../types';
import { runCommand } from '../../lib/runCommand';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';

/**
 * Merge this account into another (CA-33): pick the account to keep (same kind), see what moves
 * (entries, documents, rules, budgets, items, settings), then merge. The server moves everything in
 * one step, adds the opening balance to the kept account and removes this one; it refuses when a
 * closed period would change. Owners and accountants.
 */
interface Props {
  account: ChartAccount;
  accounts: ChartAccount[];
  onClose: () => void;
}

interface Preview { into: string; changes: Record<string, number>; total: number }

async function call(workspaceId: string, path: string, body: unknown) {
  return runCommand<Preview>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/chart-accounts${path}`, method: 'POST', body });
}

export default function MergeAccountDialog({ account, accounts, onClose }: Props) {
  const t = useArea(ledgerWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const [intoId, setIntoId] = useState('');
  // the server's answer, for the account it was asked about (a newer choice hides an older answer)
  const [answer, setAnswer] = useState<{ intoId: string; preview?: Preview; problem?: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const requestClose = useGuardedClose(intoId !== '', t('mergeAccountDialog.accountMerge'), onClose, true);
  const { dialogProps, titleId } = useDialog(requestClose, true);

  const options = useMemo(() => accounts
    .filter(a => a.id !== account.id && !a.isArchived && a.type === account.type)
    .sort((a, b) => a.code.localeCompare(b.code)), [accounts, account]);
  const into = options.find(a => a.id === intoId);
  const localProblem = into ? mergeProblem(account, into) : null;
  const current = answer && answer.intoId === intoId ? answer : null;
  const preview = current?.preview || null;
  const problem = current?.problem || '';

  // what would change, asked of the server each time the kept account changes
  useEffect(() => {
    if (!into || localProblem || !workspaceId) return undefined;
    let live = true;
    call(workspaceId, '/merge/preview', { fromId: account.id, intoId: into.id })
      .then(p => { if (live) setAnswer({ intoId: into.id, preview: p }); })
      .catch(err => { if (live) setAnswer({ intoId: into.id, problem: err instanceof Error ? err.message : String(err) }); });
    return () => { live = false; };
  }, [into, localProblem, workspaceId, account.id]);

  const submit = async () => {
    if (!into || !preview) return;
    setSaving(true);
    try {
      const done = await call(workspaceId, '/merge', { fromId: account.id, intoId: into.id }) as { warning?: string } | undefined;
      if (done?.warning) toast.warning(done.warning);
      else toast.success(t('mergeAccountDialog.mergedInto', { name: account.name, name2: into.name }));
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const label = (a: ChartAccount) => `${a.code ? `${a.code} · ` : ''}${a.name}`;

  return (
    <div {...dialogProps} className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-md w-full border border-[var(--line)]">
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{t('mergeAccountDialog.mergeIntoAnotherAccount', { label: label(account) })}</h2>
          <button type="button" onClick={requestClose} aria-label={t('mergeAccountDialog.closeMerge')} className="dialog-close p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)]">
            <X aria-hidden="true" className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 space-y-4">
          <div>
            <label htmlFor="merge-account-into" className="block text-xs font-semibold text-[var(--muted)] mb-1">{t('mergeAccountDialog.accountKeep')}</label>
            <select id="merge-account-into" value={intoId} onChange={e => setIntoId(e.target.value)} className="input-field w-full px-3 py-2 text-sm bg-[var(--ink)] border border-[var(--line)] rounded-lg text-[var(--text)]">
              <option value="">{t('mergeAccountDialog.chooseAccount')}</option>
              {options.map(a => <option key={a.id} value={a.id}>{label(a)}</option>)}
            </select>
            {options.length === 0 && <p className="text-xs text-[var(--muted)] mt-1">{t('mergeAccountDialog.noOtherAccountMergeInto', { type: account.type })}</p>}
          </div>
          {(localProblem || problem) && <p role="alert" className="text-xs text-[var(--neg)]">{localProblem || problem}</p>}
          {into && preview && (
            <p role="status" className="text-xs text-[var(--text)] bg-[var(--ink)] border border-[var(--line)] rounded-lg p-3">
              {preview.total ? t('mergeAccountDialog.willUseInsteadAmountsDo', { describeChanges: describeChanges(preview.changes), name: into.name, name2: account.name }) : t('mergeAccountDialog.nothingUsesYetAmountsDo', { name: account.name, name2: into.name })}
            </p>
          )}
          <div className="flex justify-end gap-3">
            <button type="button" onClick={requestClose} className="px-4 py-2 text-sm rounded-lg text-[var(--text)] hover:bg-[var(--ink)]">{t('journalEntryModal.cancel')}</button>
            <button type="button" disabled={!preview || saving} onClick={submit} className="px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--neg)] text-[var(--on-neg)] disabled:opacity-100 disabled:bg-[var(--surface)] disabled:text-[var(--muted)] disabled:cursor-not-allowed">
              {saving ? t('mergeAccountDialog.merging') : t('mergeAccountDialog.merge')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

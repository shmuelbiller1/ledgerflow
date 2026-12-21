import ReportSchedule from '../reporting/ReportSchedule';
import React, { useMemo, useRef, useState } from 'react';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import type { ChartAccount, DimensionDefinition } from '../../types';
import { formatCurrency } from '../../lib/utils';
import { isCashAccount } from '../../lib/txFilters';
import { commandErrorMessage, runCommand, ServerCommandError } from '../../lib/runCommand';
import {
  PAYROLL_ACCOUNT_ROLES, PAYROLL_COLUMN_SETS, payrollEntries, readPayrollCsv,
  type PayrollAccountRole, type PayrollAccounts, type PayrollProvider,
} from '../../lib/payrollProviderImport';

interface PayrollImportDialogProps {
  workspaceId: string;
  accounts: ChartAccount[];
  dimensions: DimensionDefinition[];
  currency?: string;
  onClose: () => void;
}

const field = 'w-full min-h-11 px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]';
const label = 'block text-xs font-semibold text-[var(--muted)] mb-1';
const accountLabel = (a: ChartAccount) => `${a.code ? `${a.code} - ` : ''}${a.name}`;

/**
 * PAY-1: records an outside payroll provider's results from its CSV (src/lib/payrollProviderImport.ts). The preview
 * shows each pay date's entry; the server reads the file again and posts one entry per pay date
 * (payrollImportService.ts). Nothing is guessed: every account is chosen here, and a column the provider's column set
 * does not have, a row that does not add up or a facility the books do not have stops the import with the reason.
 */
export default function PayrollImportDialog({ workspaceId, accounts, dimensions, currency, onClose }: PayrollImportDialogProps) {
  const [provider, setProvider] = useState<PayrollProvider>('gusto');
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [chosen, setChosen] = useState<PayrollAccounts>({});
  const [labelDimensionId, setLabelDimensionId] = useState('');
  const [saving, setSaving] = useState(false);
  const dirty = provider !== 'gusto' || Boolean(csv || fileName || labelDimensionId) || Object.values(chosen).some(Boolean);
  const guardedClose = useGuardedClose(dirty && !saving, 'payroll import', onClose);
  const { dialogProps, titleId } = useDialog(guardedClose, true);
  const [serverProblems, setServerProblems] = useState<string[]>([]);
  // a new file or a second click makes an earlier answer stale: only the latest request's answer is shown
  const requestSeq = useRef(0);

  const usable = accounts.filter(a => !a.isArchived);
  const choicesFor = (side: 'expense' | 'liability', role: PayrollAccountRole) => usable.filter(a => {
    const type = String(a.type || '').toLowerCase();
    if (side === 'expense') return type === 'expense' || type === 'cost_of_goods';
    if (role === 'clearing') return (type === 'liability' || type === 'asset') && !isCashAccount(a);
    return type === 'liability';
  });

  const read = useMemo(() => (csv ? readPayrollCsv(csv, provider) : { rows: [], problems: [] }), [csv, provider]);
  // the preview groups by the file's own facility names; the server matches them to the workspace's labels
  const preview = useMemo(() => payrollEntries(read.rows, chosen), [read.rows, chosen]);
  const needed = PAYROLL_ACCOUNT_ROLES.filter(r => read.rows.some(row => row[`${r.from}Cents` as const] !== 0));
  const problems = [...read.problems, ...(read.problems.length ? [] : preview.problems)];

  const loadFile = async (file: File | undefined) => {
    requestSeq.current++;
    setServerProblems([]);
    if (!file) return;
    setFileName(file.name);
    setCsv(await file.text());
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (problems.length || !preview.payDates.length) return;
    const mine = ++requestSeq.current;
    setSaving(true);
    setServerProblems([]);
    try {
      // a refusal here lists every row the payroll file could not be read as — that list is what the dialog is
      // for, so the thrown body is unpacked rather than replaced by one sentence
      let data: { entries?: Array<{ payDate: string }>; message?: string; problems?: unknown[] };
      try {
        data = await runCommand<{ entries?: Array<{ payDate: string }> }>({
          path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/pay-runs/imports`,
          method: 'POST',
          body: { provider, csv, fileName, accounts: chosen, ...(labelDimensionId ? { labelDimensionId } : {}) },
        }) ?? {};
      } catch (error) {
        if (mine !== requestSeq.current) return;
        const refusal = error instanceof ServerCommandError ? error.body as { message?: string; problems?: unknown[] } | null : null;
        setServerProblems([String(refusal?.message || commandErrorMessage(error, uiLanguageNow())), ...(Array.isArray(refusal?.problems) ? refusal.problems.map(String) : [])]);
        return;
      }
      if (mine !== requestSeq.current) return;
      const posted = data.entries || [];
      toast.success(`Payroll recorded: ${posted.length} ${posted.length === 1 ? 'entry' : 'entries'} (${posted.map(p => p.payDate).join(', ')})`);
      onClose();
    } catch (err) {
      if (mine === requestSeq.current) setServerProblems([(err as Error).message]);
    } finally {
      if (mine === requestSeq.current) setSaving(false);
    }
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-[210] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-3xl w-full max-h-[90vh] overflow-y-auto border border-[var(--line)]">
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <div>
            <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">Import payroll from a provider</h2>
            <p className="text-xs text-[var(--muted)]">Records what your payroll provider ran: one entry per pay date. It does not run payroll.</p>
          </div>
          <button type="button" onClick={guardedClose} aria-label="Close payroll import" className="min-h-11 min-w-11 p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)]">
            <X aria-hidden="true" className="w-5 h-5" />
          </button>
        </div>
        <form onSubmit={submit} className="p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="payroll-import-provider" className={label}>Provider</label>
              <select id="payroll-import-provider" value={provider} onChange={e => setProvider(e.target.value as PayrollProvider)} className={['input-field', field].filter(Boolean).join(' ')}>
                {(Object.keys(PAYROLL_COLUMN_SETS) as PayrollProvider[]).map(p => <option key={p} value={p}>{PAYROLL_COLUMN_SETS[p].name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="payroll-import-file" className={label}>CSV file</label>
              <input id="payroll-import-file" type="file" accept=".csv,text/csv" onChange={e => loadFile(e.target.files?.[0])} className={field} />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="payroll-import-label" className={label}>Split costs by label (optional)</label>
              <select id="payroll-import-label" value={labelDimensionId} onChange={e => setLabelDimensionId(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
                <option value="">Do not split</option>
                {dimensions.filter(d => !d.isWorld).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <p className="text-xs text-[var(--muted)] mt-1">The file's department or location must name one of this label's values exactly.</p>
            </div>
          </div>

          {csv && !read.problems.length && (
            <fieldset className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <legend className="text-sm font-semibold text-[var(--text)] mb-2">Accounts</legend>
              {needed.map(r => (
                <div key={r.role}>
                  <label htmlFor={`payroll-import-${r.role}`} className={label}>{r.label}</label>
                  <select id={`payroll-import-${r.role}`} value={chosen[r.role] || ''} onChange={e => setChosen(c => ({ ...c, [r.role]: e.target.value || undefined }))} className={['input-field', field].filter(Boolean).join(' ')}>
                    <option value="">Choose an account</option>
                    {choicesFor(r.side, r.role).map(a => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
                  </select>
                </div>
              ))}
            </fieldset>
          )}

          {problems.length > 0 && csv && (
            <ul role="alert" className="text-xs text-[var(--neg)] space-y-1 list-disc pl-5">{problems.map(p => <li key={p}>{p}</li>)}</ul>
          )}
          {serverProblems.length > 0 && (
            <ul role="alert" className="text-xs text-[var(--neg)] space-y-1 list-disc pl-5" data-testid="payroll-import-refused">{serverProblems.map(p => <li key={p}>{p}</li>)}</ul>
          )}

          {!problems.length && preview.payDates.map(p => (
            <div key={p.payDate} className="border border-[var(--line)] rounded-lg" data-testid="payroll-import-preview">
              <div className="px-3 py-2 bg-[var(--panel)] text-sm font-semibold text-[var(--text)] flex justify-between">
                <span>Pay date {p.payDate} · {p.totals.people} {p.totals.people === 1 ? 'person' : 'people'}</span>
                <span className="tabular-nums">Cost {formatCurrency(p.totals.costCents, currency)}</span>
              </div>
              <ReportSchedule
                caption={<>The entry for the pay date {p.payDate}</>}
                captionClassName="sr-only"
                tableClassName="w-full text-xs"
                headRowClassName="text-[var(--muted)]"
                bodyClassName=""
                rowClassName="border-t border-[var(--line)]"
                rows={PAYROLL_ACCOUNT_ROLES.map((r) => {
                  const cents = p.lines.filter((l) => l.role === r.role).reduce((s, l) => s + l.amountCents, 0);
                  const name = usable.find((a) => a.id === chosen[r.role])?.name || r.label;
                  return { r, cents, name };
                }).filter((row) => row.cents !== 0)}
                rowKey={({ r }) => r.role}
                rowHeaderClassName="font-normal text-start"
                columns={[
                  { header: 'Account', headClassName: 'text-left px-3 py-1', className: 'px-3 py-1 text-[var(--text)]', cell: ({ name }) => name },
                  {
                    header: 'Debit',
                    headClassName: 'text-right px-3 py-1', className: 'px-3 py-1 text-right tabular-nums',
                    cell: ({ cents }) => (cents > 0 ? formatCurrency(cents, currency) : ''),
                  },
                  {
                    header: 'Credit',
                    headClassName: 'text-right px-3 py-1', className: 'px-3 py-1 text-right tabular-nums',
                    cell: ({ cents }) => (cents < 0 ? formatCurrency(-cents, currency) : ''),
                  },
                ]}
              />
            </div>
          ))}

          <p className="text-xs text-[var(--muted)]">The same file is refused a second time. To correct an imported pay date, reverse its entry (Reverse &amp; Correct), then import the corrected file. Pay the net amount from the bank to the payroll clearing account.</p>
          <div className="flex justify-end gap-3">
            <button type="button" onClick={guardedClose} className="min-h-11 px-4 py-2 text-sm rounded-lg text-[var(--text)] hover:bg-[var(--elevated)]">Cancel</button>
            <button type="submit" disabled={saving || !!problems.length || !preview.payDates.length} className="min-h-11 px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--contrast-bg)] text-[var(--contrast-fg)] disabled:opacity-50">
              {saving ? 'Recording…' : `Record ${preview.payDates.length || ''} ${preview.payDates.length === 1 ? 'entry' : 'entries'}`.replace(/\s+/g, ' ')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

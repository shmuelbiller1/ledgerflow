/**
 * #1335 B5: global workspace policy defaults with a safe preview.
 *
 * The admin sets the operational policy defaults (limits and pricing fields only) and previews,
 * per workspace, exactly which fields differ from the proposed defaults. The apply targets only
 * the previewed workspaces the admin selects, and the server contract is strictly scoped to the
 * policy fields — plan (the paid subscription), balances, seats and the grant ledger can never
 * be overwritten by a defaults apply. Every target gets an explicit outcome.
 */
import { useRef, useState } from 'react';
import { Sliders, Loader2, AlertOctagon, CheckCircle2, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { fetchWithAuth, errorMessage } from './SystemCommandCenterShared';
import { Labelled } from '../ui/Labelled';
import { adminWords } from '../../locales/areas/admin';
import { useArea } from '../../locales/useArea';
import { serverAnswer } from '../../locales/serverAnswer';

interface DefaultFields {
  concurrentUserLimit?: number;
  apiQuotaMonthlyLimitCents?: number;
  creditCostMultiplier?: number;
  quotaCentsMultiplier?: number;
  customKeyCreditCharge?: number;
  customKeyCentsCharge?: number;
  freeWorkspaceTxCap?: number;
}
interface Diff { field: string; current: unknown; default: unknown }
interface PreviewWorkspace { id: string; name: string; diffs: Diff[] }
interface Preview { defaults: DefaultFields; workspaces: PreviewWorkspace[]; total?: number; nextStartAfter?: string | null }
interface ApplyOutcome {
  updated: Array<{ id: string; fields: string[] }>;
  skipped: Array<{ id: string; reason: string }>;
}

const EMPTY_FORM: DefaultFields = {
  concurrentUserLimit: 50,
  apiQuotaMonthlyLimitCents: 0,
  creditCostMultiplier: 1,
  quotaCentsMultiplier: 1,
  customKeyCreditCharge: 10,
  customKeyCentsCharge: 0,
  freeWorkspaceTxCap: 100,
};

const NUMBER_FIELDS: Array<{ key: keyof DefaultFields; label: string; hint: string }> = [
  { key: 'concurrentUserLimit', get label() { return adminWords.t('globalDefaultsPanel.concurrentUserLimit'); }, get hint() { return adminWords.t('globalDefaultsPanel.defaultSimultaneousUsersPerWorkspace'); } },
  { key: 'apiQuotaMonthlyLimitCents', get label() { return adminWords.t('globalDefaultsPanel.monthlyApiQuotaCents'); }, get hint() { return adminWords.t('globalDefaultsPanel.defaultMonthlyQuotaCapCents'); } },
  { key: 'creditCostMultiplier', get label() { return adminWords.t('globalDefaultsPanel.creditCostMultiplier'); }, get hint() { return adminWords.t('globalDefaultsPanel.defaultMultiplierCreditCharges'); } },
  { key: 'quotaCentsMultiplier', get label() { return adminWords.t('globalDefaultsPanel.quotaCentsMultiplier'); }, get hint() { return adminWords.t('globalDefaultsPanel.defaultMultiplierQuotaCents'); } },
  { key: 'customKeyCreditCharge', get label() { return adminWords.t('globalDefaultsPanel.customKeyCreditCharge'); }, get hint() { return adminWords.t('globalDefaultsPanel.defaultCreditsChargedPerCustom'); } },
  { key: 'customKeyCentsCharge', get label() { return adminWords.t('globalDefaultsPanel.customKeyCentsCharge'); }, get hint() { return adminWords.t('globalDefaultsPanel.defaultCentsChargedPerCustom'); } },
  { key: 'freeWorkspaceTxCap', get label() { return adminWords.t('globalDefaultsPanel.freeWorkspaceTxCap'); }, get hint() { return adminWords.t('globalDefaultsPanel.defaultTransactionCapFreeWorkspaces'); } },
];

export function GlobalDefaultsPanel() {
  const words = useArea(adminWords);
  const [form, setForm] = useState<DefaultFields>(EMPTY_FORM);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [outcome, setOutcome] = useState<ApplyOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Monotonic request sequences: a later Preview/Apply invalidates an earlier in-flight
  // response, so its state writes can never clobber the newer one (stale-async guard).
  const previewSeq = useRef(0);
  const applySeq = useRef(0);
  const applyOperation = useRef({ payload: '', id: '' });

  const updateField = (key: keyof DefaultFields, value: number | undefined) => {
    // Any edit invalidates both the in-flight preview and the last apply outcome.
    previewSeq.current += 1;
    setLoading(false);
    setForm(prev => ({ ...prev, [key]: value }));
    setPreview(null);
    setSelected(new Set());
    setOutcome(null);
    applyOperation.current = { payload: '', id: '' };
  };

  const runPreview = async (startAfter = '') => {
    const seq = ++previewSeq.current;
    const proposedDefaults = form;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchWithAuth('/api/v1/admin/workspace-defaults/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaults: proposedDefaults, ...(startAfter ? { startAfter } : {}) }),
      });
      const data = (await res.json().catch(() => ({}))) as Preview & { status?: string; message?: string };
      if (seq !== previewSeq.current) return;
      if (!res.ok || data?.status !== 'success') throw new Error(serverAnswer(data?.message) || words('globalDefaultsPanel.previewUnavailable'));
      setPreview(data);
      setSelected(new Set(data.workspaces.filter(w => w.diffs.length > 0).map(w => w.id)));
    } catch (err) {
      if (seq !== previewSeq.current) return;
      setError(errorMessage(err));
    } finally {
      if (seq === previewSeq.current) setLoading(false);
    }
  };

  const toggle = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const runApply = async () => {
    if (!preview) return;
    const currentPreview = preview;
    const targets = currentPreview.workspaces.filter(w => selected.has(w.id));
    if (targets.length === 0) {
      toast.warning(words('globalDefaultsPanel.selectLeastOneWorkspaceApply'));
      return;
    }
    if (!window.confirm(words('globalDefaultsPanel.applyTheseDefaultsWorkspaceS', { count: targets.length }))) return;
    const seq = ++applySeq.current;
    // Apply the exact values the server previewed, not a newer form object. An unchanged retry
    // reuses its operation id; any changed values or targets produce a new operation identity.
    const payload = { defaults: currentPreview.defaults, workspaceIds: targets.map(t => t.id) };
    const fingerprint = JSON.stringify(payload);
    if (applyOperation.current.payload !== fingerprint) {
      applyOperation.current = { payload: fingerprint, id: crypto.randomUUID() };
    }
    const operationId = applyOperation.current.id;
    setApplying(true);
    setError(null);
    setOutcome(null);
    try {
      const res = await fetchWithAuth('/api/v1/admin/workspace-defaults', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-operation-id': operationId },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (seq !== applySeq.current) return;
      if (!res.ok || data?.status !== 'success') throw new Error(serverAnswer(data?.message) || words('globalDefaultsPanel.applyFailed'));
      const result: ApplyOutcome = { updated: data.data?.updated ?? [], skipped: data.data?.skipped ?? [] };
      applyOperation.current = { payload: '', id: '' };
      setOutcome(result);
      if (result.updated.length) {
        toast.success(result.skipped.length ? words('globalDefaultsPanel.defaultsAppliedWorkspaceSSkipped', { count: result.updated.length, count2: result.skipped.length }) : words('globalDefaultsPanel.defaultsAppliedWorkspaceS', { count: result.updated.length }));
      } else {
        toast.warning(result.skipped.length ? words('globalDefaultsPanel.noWorkspacesChangedSkipped', { count: result.skipped.length }) : words('globalDefaultsPanel.noWorkspacesChanged'));
      }
      await runPreview();
    } catch (err) {
      if (seq !== applySeq.current) return;
      toast.error(errorMessage(err));
    } finally {
      if (seq === applySeq.current) setApplying(false);
    }
  };

  return (
    <div className="bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-3xs overflow-hidden">
      <div className="p-4 md:p-6 border-b border-[var(--line)] flex items-center gap-3">
        <Sliders aria-hidden="true" size={16} className="text-[var(--brass-text)]" />
        <h2 className="text-xs font-black uppercase tracking-widest text-[var(--text)]">{words('globalDefaultsPanel.globalWorkspacePolicyDefaults')}</h2>
      </div>
      <div className="p-6 md:p-8 space-y-6">
        <p className="flex items-start gap-2 text-sm text-[var(--muted)]">
          <ShieldAlert aria-hidden="true" size={14} className="mt-0.5 shrink-0" />
          {words('globalDefaultsPanel.defaultsCoverOperationalPolicyFields')}
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {NUMBER_FIELDS.map(f => (
            <div key={f.key} className="space-y-1">
              <Labelled label={f.label} labelClassName="block text-xs font-bold text-[var(--text)] tracking-wide">
                <input
                  type="number"
                  aria-label={f.label}
                  value={String(form[f.key] ?? '')}
                  disabled={applying}
                  onChange={e => updateField(f.key, e.target.value === '' ? undefined : Number(e.target.value))}
                  className="input-field w-full bg-[var(--surface)] border border-[var(--line)] rounded-xl px-3 py-2 text-sm font-mono focus:border-[var(--focus)] focus:ring-2 focus:ring-[var(--focus)] transition-all"
                />
              </Labelled>
              <p className="text-xs text-[var(--muted)]">{f.hint}</p>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => runPreview()}
            disabled={loading || applying}
            className="px-4 py-2 rounded-xl bg-[var(--ink)] text-[var(--text)] text-xs font-black uppercase tracking-widest border border-[var(--line)] hover:bg-[var(--brass)] hover:text-[var(--on-brass)] transition-all cursor-pointer disabled:opacity-50"
          >
            {loading ? <Loader2 aria-hidden="true" size={12} className="animate-spin inline mr-1.5" /> : null}
            {words('globalDefaultsPanel.previewAffectedWorkspaces')}
          </button>
          <button
            type="button"
            onClick={runApply}
            disabled={applying || loading || !preview}
            className="px-4 py-2 rounded-xl bg-[var(--brass)] text-[var(--ink)] text-xs font-black uppercase tracking-widest border border-[var(--brass)] hover:opacity-90 transition-all cursor-pointer disabled:opacity-50"
          >
            {applying ? <Loader2 aria-hidden="true" size={12} className="animate-spin inline mr-1.5" /> : null}
            {words('globalDefaultsPanel.applySelected', { count: selected.size })}
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 text-sm text-[var(--neg)]"><AlertOctagon aria-hidden="true" size={14} /> {error}</div>
        )}

        {outcome && (
          <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-2" role="status" aria-live="polite">
            <h3 className="text-xs font-black uppercase tracking-wider text-[var(--text)]">{words('globalDefaultsPanel.lastApplyOutcome')}</h3>
            {outcome.updated.length === 0 && outcome.skipped.length === 0 && <p className="text-xs text-[var(--muted)]">{words('globalDefaultsPanel.noTargetOutcomesWereReturned')}</p>}
            <ul className="space-y-1 text-xs text-[var(--muted)]">
              {outcome.updated.map(item => <li key={`updated-${item.id}`}>{words('globalDefaultsPanel.updated', { id: item.id, fields: item.fields.join(', ') })}</li>)}
              {outcome.skipped.map(item => <li key={`skipped-${item.id}`}>{words('globalDefaultsPanel.skipped', { id: item.id, reason: item.reason })}</li>)}
            </ul>
          </div>
        )}

        {preview && (
          <div className="space-y-3">
            <h3 className="text-sm font-black uppercase tracking-wider text-[var(--text)]">
              {words('globalDefaultsPanel.safePreviewWorkspacesDiffer', { count: preview.workspaces.filter(w => w.diffs.length > 0).length, count2: preview.workspaces.length })}
            </h3>
            {(preview.total ?? 0) > preview.workspaces.length && (
              <div className="flex flex-wrap items-center gap-3 text-sm text-[var(--muted)]">
                <p>{words('globalDefaultsPanel.pageShows', { count: preview.workspaces.length, total: preview.total ?? preview.workspaces.length })}</p>
                {preview.nextStartAfter && <button type="button" disabled={loading || applying} onClick={() => runPreview(preview.nextStartAfter ?? '')} className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-xs font-bold disabled:opacity-40">{words('globalDefaultsPanel.nextWorkspaces')}</button>}
              </div>
            )}
            {preview.workspaces.length === 0 ? (
              <p className="text-sm text-[var(--muted)]">{words('globalDefaultsPanel.noWorkspacesSnapshot')}</p>
            ) : (
              preview.workspaces.map(w => (
                <div key={w.id} className="p-3 bg-[var(--ink)] rounded-xl border border-[var(--line)]">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={selected.has(w.id)}
                      disabled={applying}
                      onChange={() => toggle(w.id)}
                      className="accent-[var(--brass)]"
                    />
                    <span className="text-sm font-bold text-[var(--text)]">{w.name}</span>
                    <span className="text-xs font-mono text-[var(--muted)]">{w.id}</span>
                  </label>
                  {w.diffs.length === 0 ? (
                    <p className="ml-6 text-xs text-[var(--muted)] mt-1 flex items-center gap-1">
                      <CheckCircle2 aria-hidden="true" size={12} className="text-[var(--pos)]" />
                      {words('globalDefaultsPanel.alreadyMatchesProposedDefaultsNothing')}
                    </p>
                  ) : (
                    <ul className="ml-6 mt-1 space-y-0.5">
                      {w.diffs.map(d => (
                        <li key={d.field} className="text-xs font-mono text-[var(--muted)]">
                          {d.field}: <span className="text-[var(--neg)]">{d.current === null ? words('globalDefaultsPanel.notSet') : String(d.current)}</span> → <span className="text-[var(--pos)]">{String(d.default)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}

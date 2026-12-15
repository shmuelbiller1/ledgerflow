/**
 * #1335 B5: workspace detail in the admin command center.
 *
 * Picks one workspace from the telemetry tenant list and shows its full administrative
 * state in one place — the policy and billing fields on the workspace document, plus every
 * platform grant that covers it (platform-wide scope or an explicit workspace selection).
 * Read-only: editing stays in the workspace policy dialog, so this detail view never
 * competes with an editor.
 */
import { useEffect, useState } from 'react';
import { Building, Loader2, AlertOctagon, ShieldCheck } from 'lucide-react';
import { fetchWithAuth, errorMessage } from './SystemCommandCenterShared';

interface Tenant { id: string; name: string }
interface GrantRow {
  id: string; kind: string; level?: string; scope: string; status: string;
  expiresAt?: string | null; reason: string; uid: string; email?: string;
  workspaceIds?: string[];
}
interface WorkspaceDetail {
  id: string; name: string; plan?: string; concurrentUserLimit?: number; maxSeats?: number;
  computeCreditBalance?: number; apiQuotaMonthlyLimitCents?: number;
  creditCostMultiplier?: number; quotaCentsMultiplier?: number; bypassBilling?: boolean;
  customKeyCreditCharge?: number; customKeyCentsCharge?: number; freeWorkspaceTxCap?: number;
  grants: GrantRow[];
}

const POLICY_FIELDS: Array<{ key: keyof WorkspaceDetail; label: string }> = [
  { key: 'plan', label: 'Plan' },
  { key: 'concurrentUserLimit', label: 'Concurrent user limit' },
  { key: 'maxSeats', label: 'Max seats' },
  { key: 'computeCreditBalance', label: 'Compute credit balance' },
  { key: 'apiQuotaMonthlyLimitCents', label: 'Monthly API quota (cents)' },
  { key: 'creditCostMultiplier', label: 'Credit cost multiplier' },
  { key: 'quotaCentsMultiplier', label: 'Quota cents multiplier' },
  { key: 'bypassBilling', label: 'Billing bypass' },
  { key: 'customKeyCreditCharge', label: 'Custom key credit charge' },
  { key: 'customKeyCentsCharge', label: 'Custom key cents charge' },
  { key: 'freeWorkspaceTxCap', label: 'Free workspace tx cap' },
];

export function WorkspaceDetailPanel({ tenants }: { tenants: Tenant[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // One view state, updated only inside async callbacks (react-hooks/set-state-in-effect):
  // the effect body itself never calls setState. Loading is derived: a selection whose
  // response has not landed yet (view.id !== selectedId) is loading.
  const [view, setView] = useState<{ id: string | null; detail: WorkspaceDetail | null; error: string | null }>({
    id: null, detail: null, error: null,
  });

  useEffect(() => {
    if (selectedId === null) return;
    let active = true;
    void fetchWithAuth(`/api/v1/admin/workspaces/${encodeURIComponent(selectedId)}`)
      .then(async res => ({ ok: res.ok, data: await res.json().catch(() => ({})) }))
      .then(({ ok, data }) => {
        if (!active) return;
        if (!ok || data?.status !== 'success' || !data.workspace) {
          setView({ id: selectedId, detail: null, error: data?.message || 'Workspace detail unavailable' });
          return;
        }
        setView({ id: selectedId, detail: { ...data.workspace, grants: data.grants ?? [] }, error: null });
      })
      .catch(err => { if (active) setView({ id: selectedId, detail: null, error: errorMessage(err) }); });
    return () => { active = false; };
  }, [selectedId]);

  const loading = selectedId !== null && view.id !== selectedId;
  const detail = view.id === selectedId ? view.detail : null;
  const error = view.id === selectedId ? view.error : null;

  return (
    <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[32px] shadow-3xs overflow-hidden">
      <div className="p-4 md:p-6 border-b border-[var(--line)] flex items-center gap-3">
        <Building aria-hidden="true" size={16} className="text-[#0047AB]" />
        <h2 className="text-xs font-black uppercase tracking-widest text-[var(--text)]">Workspace detail</h2>
        <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">Read-only — edit policies in the workspace dialog</span>
      </div>
      <div className="p-6 md:p-8 space-y-6">
        {tenants.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">No workspaces in the telemetry snapshot to inspect.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {tenants.map(t => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSelectedId(t.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer ${
                  selectedId === t.id
                    ? 'bg-[var(--brass)] text-[var(--ink)] border-[var(--brass)]'
                    : 'bg-[var(--surface)] text-[var(--muted)] border-[var(--line)] hover:bg-[var(--ink)] hover:text-[var(--text)]'
                }`}
              >
                {t.name}
              </button>
            ))}
          </div>
        )}

        {loading && <div className="flex items-center gap-2 text-sm text-[var(--muted)]"><Loader2 aria-hidden="true" size={14} className="animate-spin" /> Loading workspace…</div>}
        {error && (
          <div className="flex items-center gap-2 text-sm text-rose-600"><AlertOctagon aria-hidden="true" size={14} /> {error}</div>
        )}

        {detail && !loading && (
          <div className="space-y-6">
            <div>
              <h3 className="text-sm font-black uppercase tracking-wider text-[var(--text)]">{detail.name}</h3>
              <p className="text-xs font-mono text-[var(--muted)] mt-0.5">{detail.id}</p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {POLICY_FIELDS.map(f => (
                <div key={f.key} className="p-3 bg-[var(--ink)] rounded-xl border border-[var(--line)]">
                  <p className="text-[11px] font-bold text-slate-700 tracking-wide uppercase">{f.label}</p>
                  <p className="text-sm font-mono text-[var(--text)] mt-1 break-all">
                    {String(detail[f.key] ?? '—')}
                  </p>
                </div>
              ))}
            </div>

            <div>
              <div className="flex items-center gap-2 mb-3">
                <ShieldCheck aria-hidden="true" size={14} className="text-[#0047AB]" />
                <h3 className="text-sm font-black uppercase tracking-wider text-[var(--text)]">
                  Grants covering this workspace ({detail.grants.length})
                </h3>
              </div>
              {detail.grants.length === 0 ? (
                <p className="text-sm text-[var(--muted)]">No platform grants cover this workspace.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-[11px] font-bold uppercase tracking-wider text-[var(--muted)] border-b border-[var(--line)]">
                        <th className="py-2 pr-3">Grant</th>
                        <th className="py-2 pr-3">Kind / level</th>
                        <th className="py-2 pr-3">Scope</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 pr-3">Expiry</th>
                        <th className="py-2">Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.grants.map(g => (
                        <tr key={g.id} className="border-b border-[var(--line)] last:border-0">
                          <td className="py-2 pr-3 font-mono text-xs">{g.email || g.uid}</td>
                          <td className="py-2 pr-3">{g.kind}{g.level ? ` · ${g.level}` : ''}</td>
                          <td className="py-2 pr-3 text-xs">{g.scope === 'all_owned_workspaces' ? 'All owned workspaces' : `${g.workspaceIds?.length ?? 0} selected`}</td>
                          <td className="py-2 pr-3">
                            <span className={`text-xs font-black uppercase tracking-widest px-1.5 py-0.5 rounded-full border ${
                              g.status === 'active' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'
                            }`}>{g.status}</span>
                          </td>
                          <td className="py-2 pr-3 font-mono text-xs">{g.expiresAt ? g.expiresAt.slice(0, 10) : '—'}</td>
                          <td className="py-2 text-xs text-[var(--muted)]">{g.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

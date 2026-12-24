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
import { planFor } from '../../lib/plans';
import { planSourceText } from '../../lib/planSourceText';
import { RowTable } from '../ui/RowTable';
import { fetchWithAuth, errorMessage } from './SystemCommandCenterShared';
import { adminWords } from '../../locales/areas/admin';
import { settingsAccessWords } from '../../locales/areas/settings-access';
import { fillNodes } from '../../locales/fillNodes';
import { screenLocale } from '../../lib/monthTitle';
import { useArea } from '../../locales/useArea';
import { serverAnswer } from '../../locales/serverAnswer';
import { stateWord } from '../../lib/stateWord';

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
  seatCount?: number; seatLimit?: number;
  grants: GrantRow[];
  entitlement?: Entitlement;
  checkedAt?: string;
}
/** What enforcement answers for this workspace, resolved by the server (the customer's Billing screen shows the same). */
interface Entitlement {
  effectivePlan: string; planSource: string; billingBypassed: boolean; tester: boolean; stillBilled: boolean;
  subscriptionStatus: string | null; paymentStatus: string | null; planEndsAt: string | null; grantExpiresAt: string | null;
  discrepancies: string[];
}

const POLICY_FIELDS: Array<{ key: keyof WorkspaceDetail; label: string }> = [
  { key: 'plan', get label() { return adminWords.t('workspaceDetailPanel.storedPlan'); } },
  { key: 'seatCount', get label() { return adminWords.t('workspaceDetailPanel.people'); } },
  { key: 'seatLimit', get label() { return adminWords.t('workspaceDetailPanel.seatLimitInForce'); } },
  { key: 'concurrentUserLimit', get label() { return adminWords.t('globalDefaultsPanel.concurrentUserLimit'); } },
  { key: 'maxSeats', get label() { return adminWords.t('workspaceDetailPanel.maxSeats'); } },
  { key: 'computeCreditBalance', get label() { return adminWords.t('workspaceDetailPanel.computeCreditBalance'); } },
  { key: 'apiQuotaMonthlyLimitCents', get label() { return adminWords.t('globalDefaultsPanel.monthlyApiQuotaCents'); } },
  { key: 'creditCostMultiplier', get label() { return adminWords.t('globalDefaultsPanel.creditCostMultiplier'); } },
  { key: 'quotaCentsMultiplier', get label() { return adminWords.t('globalDefaultsPanel.quotaCentsMultiplier'); } },
  { key: 'bypassBilling', get label() { return adminWords.t('workspaceDetailPanel.billingBypass'); } },
  { key: 'customKeyCreditCharge', get label() { return adminWords.t('globalDefaultsPanel.customKeyCreditCharge'); } },
  { key: 'customKeyCentsCharge', get label() { return adminWords.t('globalDefaultsPanel.customKeyCentsCharge'); } },
  { key: 'freeWorkspaceTxCap', get label() { return adminWords.t('globalDefaultsPanel.freeWorkspaceTxCap'); } },
];

export function WorkspaceDetailPanel({ tenants, selectedId: openId, onSelect }: {
  tenants: Tenant[];
  /** The workspace opened from the registry; without these the panel keeps its own choice. */
  selectedId?: string | null;
  onSelect?: (id: string) => void;
}) {
  const words = useArea(adminWords);
  useArea(settingsAccessWords); // the plan-source words come from there
  const [ownId, setOwnId] = useState<string | null>(null);
  const selectedId = openId === undefined ? ownId : openId;
  const setSelectedId = onSelect ?? setOwnId;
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
          setView({ id: selectedId, detail: null, error: serverAnswer(data?.message) || adminWords.t('workspaceDetailPanel.workspaceDetailUnavailable') });
          return;
        }
        setView({ id: selectedId, detail: { ...data.workspace, grants: data.grants ?? [], entitlement: data.entitlement, checkedAt: data.checkedAt }, error: null });
      })
      .catch(err => { if (active) setView({ id: selectedId, detail: null, error: errorMessage(err) }); });
    return () => { active = false; };
  }, [selectedId]);

  const loading = selectedId !== null && view.id !== selectedId;
  const detail = view.id === selectedId ? view.detail : null;
  const error = view.id === selectedId ? view.error : null;

  return (
    <div id="workspace-detail" className="bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-3xs overflow-hidden">
      <div className="p-4 md:p-6 border-b border-[var(--line)] flex items-center gap-3">
        <Building aria-hidden="true" size={16} className="text-[var(--brass-text)]" />
        <h2 className="text-xs font-black uppercase tracking-widest text-[var(--text)]">{words('workspaceDetailPanel.workspaceDetail')}</h2>
        <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{words('workspaceDetailPanel.readOnlyEditPoliciesWorkspace')}</span>
      </div>
      <div className="p-6 md:p-8 space-y-6">
        {tenants.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">{words('workspaceDetailPanel.noWorkspacesOnPage')}</p>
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

        {loading && <div className="flex items-center gap-2 text-sm text-[var(--muted)]"><Loader2 aria-hidden="true" size={14} className="animate-spin" /> {words('workspaceDetailPanel.loadingWorkspace')}</div>}
        {error && (
          <div className="flex items-center gap-2 text-sm text-[var(--neg)]"><AlertOctagon aria-hidden="true" size={14} /> {error}</div>
        )}

        {detail && !loading && (
          <div className="space-y-6">
            <div>
              <h3 className="text-sm font-black uppercase tracking-wider text-[var(--text)]">{detail.name}</h3>
              <p className="text-xs font-mono text-[var(--muted)] mt-0.5">{detail.id}</p>
              {detail.checkedAt && <p className="text-xs text-[var(--muted)] mt-0.5">{words('workspaceDetailPanel.readAt', { time: new Date(detail.checkedAt).toLocaleString(screenLocale()) })}</p>}
            </div>
            {detail.entitlement && (
              <div className="space-y-1 text-sm text-[var(--text)]" role="note" aria-label={words('workspaceDetailPanel.planInForce')}>
                <p>
                  {fillNodes(words('workspaceDetailPanel.planInForceIs'), { plan: <strong>{planFor(detail.entitlement.effectivePlan).name}</strong>, source: planSourceText(detail.entitlement.planSource) })}
                  {detail.entitlement.grantExpiresAt && <> {fillNodes(words('workspaceDetailPanel.until'), { date: <bdi>{detail.entitlement.grantExpiresAt.slice(0, 10)}</bdi> })}</>}
                  {detail.entitlement.tester && ' · tester'}
                </p>
                <p className="text-[var(--muted)]">
                  {detail.entitlement.stillBilled
                    ? words('workspaceDetailPanel.stripeStillCharges', { status: detail.entitlement.paymentStatus || detail.entitlement.subscriptionStatus || words('workspaceDetailPanel.statusNotRecorded') })
                    : words('workspaceDetailPanel.noStripeSubscription')}
                </p>
                {detail.entitlement.discrepancies.map(d => <p key={d} className="text-[var(--warn)]">{d}</p>)}
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {POLICY_FIELDS.map(f => (
                <div key={f.key} className="p-3 bg-[var(--ink)] rounded-xl border border-[var(--line)]">
                  <p className="text-xs font-bold text-[var(--text)] tracking-wide uppercase">{f.label}</p>
                  <p className="text-sm font-mono text-[var(--text)] mt-1 break-all">
                    {String(detail[f.key] ?? words('systemTelemetryPanel.notSet'))}
                  </p>
                </div>
              ))}
            </div>

            <div>
              <div className="flex items-center gap-2 mb-3">
                <ShieldCheck aria-hidden="true" size={14} className="text-[var(--brass-text)]" />
                <h3 className="text-sm font-black uppercase tracking-wider text-[var(--text)]">
                  {words('workspaceDetailPanel.grantsCoveringWorkspace', { count: detail.grants.length })}
                </h3>
              </div>
              {detail.grants.length === 0 ? (
                <p className="text-sm text-[var(--muted)]">{words('workspaceDetailPanel.noPlatformGrantsCoverWorkspace')}</p>
              ) : (
                <RowTable
                  caption={words('workspaceDetailPanel.grantsCovering', { name: detail.name })}
                  rows={detail.grants}
                  rowKey={g => g.id}
                  columns={[
                    {
                      header: words('systemUsersPanel.grant'),
                      rowHeader: true,
                      cell: g => <span className="font-mono text-xs">{g.email || g.uid}</span>,
                    },
                    {
                      header: words('workspaceDetailPanel.kindLevel'),
                      cell: g => `${g.kind}${g.level ? ` · ${g.level}` : ''}`,
                    },
                    {
                      header: words('grantManagementPanel.scope'),
                      cell: g => g.scope === 'all_owned_workspaces' ? words('workspaceDetailPanel.allOwnedWorkspaces') : words('workspaceDetailPanel.selected', { count: g.workspaceIds?.length ?? 0 }),
                    },
                    {
                      header: words('systemTelemetryPanel.status'),
                      cell: g => (
                        <span className={`text-xs font-black uppercase tracking-widest px-1.5 py-0.5 rounded-full border ${
                          g.status === 'active' ? 'bg-[var(--pos)]/10 text-[var(--pos)] border-[var(--pos)]/30' : 'bg-[var(--surface)] text-[var(--muted)] border-[var(--line)]'
                        }`}>{stateWord(g.status)}</span>
                      ),
                    },
                    {
                      header: words('workspaceDetailPanel.expiry'),
                      cell: g => <span className="font-mono text-xs">{g.expiresAt ? g.expiresAt.slice(0, 10) : '—'}</span>,
                    },
                    {
                      header: words('workspaceDetailPanel.reason'),
                      cell: g => <span className="text-xs text-[var(--muted)]">{g.reason}</span>,
                    },
                  ]}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

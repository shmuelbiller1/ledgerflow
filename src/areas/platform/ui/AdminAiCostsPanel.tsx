import React, { useEffect, useState } from 'react';
import { RowTable } from '../../../components/ui/RowTable';
import { fetchWithAuth } from '../../../components/platform/SystemCommandCenterShared';
import { adminWords } from '../../../locales/areas/admin';
import { useArea } from '../../../locales/useArea';
import { screenLocale } from '../../../lib/monthTitle';

interface AiCostRow {
  workspaceId: string;
  name: string;
  providerCostCents: number;
  chargedCredits: number;
  turns: number;
  unpricedTurns: number;
}

interface AiCostReport {
  checkedAt: string;
  month: string;
  rows: AiCostRow[];
}

/** Platform-admin only: provider cost beside charged credits, for each business and month. */
export function AdminAiCostsPanel() {
  const t = useArea(adminWords);
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{ key: string; report?: AiCostReport; error?: string } | null>(null);
  const key = JSON.stringify([month, version]);
  useEffect(() => {
    if (!month) return;
    let live = true;
    void (async () => {
      const res = await fetchWithAuth(`/api/v1/admin/ai-costs?month=${encodeURIComponent(month)}`);
      const body = await res.json().catch(() => ({})) as Partial<AiCostReport> & { message?: string; error?: string };
      if (!res.ok) throw new Error(body.message || body.error || adminWords.t('adminAiCostsPanel.loadFailed', { status: res.status }));
      if (!Array.isArray(body.rows)) throw new Error(adminWords.t('adminAiCostsPanel.invalidAnswer'));
      return body as AiCostReport;
    })()
      .then(report => { if (live) setResult({ key, report }); })
      .catch(err => { if (live) setResult({ key, error: err instanceof Error ? err.message : adminWords.t('adminAiCostsPanel.loadFailed', { status: '?' }) }); });
    return () => { live = false; };
  }, [key, month]);
  const current = result?.key === key ? result : null;
  const number = (n: number) => Number(n.toFixed(4)).toLocaleString(screenLocale(), { maximumFractionDigits: 4 });
  return <section aria-labelledby="admin-ai-costs-title" className="bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-3xs p-4 md:p-6 space-y-4">
    <div>
      <h2 id="admin-ai-costs-title" className="text-xs font-black uppercase tracking-widest text-[var(--text)]">{t('adminAiCostsPanel.title')}</h2>
      <p className="text-xs text-[var(--muted)] mt-1">{t('adminAiCostsPanel.intro')}</p>
    </div>
    <div className="flex flex-wrap items-end gap-3">
      <label className="block space-y-1">
        <span className="block text-xs font-bold text-[var(--muted)]">{t('adminAiCostsPanel.month')}</span>
        <input type="month" value={month} onChange={e => setMonth(e.target.value)} className="input-field min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-sm" />
      </label>
      <button type="button" onClick={() => setVersion(v => v + 1)} className="min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold">{t('adminAiCostsPanel.refresh')}</button>
    </div>
    {!current && <p role="status" className="text-sm text-[var(--muted)]">{t('adminAiCostsPanel.loading')}</p>}
    {current?.error && <p role="alert" className="text-sm text-[var(--neg)]">{current.error}</p>}
    {current?.report && current.report.rows.length === 0 && <p className="text-sm text-[var(--muted)]">{t('adminAiCostsPanel.empty')}</p>}
    {current?.report && current.report.rows.length > 0 && <div className="overflow-x-auto" role="region" aria-label={t('adminAiCostsPanel.title')} tabIndex={0}>
      <RowTable
        caption={t('adminAiCostsPanel.title')} rows={current.report.rows} rowKey={row => row.workspaceId} rowHeaderColumn={false}
        tableClassName="min-w-full text-sm text-left" rowClassName="border-t border-[var(--line)]"
        columns={[
          { header: t('adminAiCostsPanel.business'), className: 'py-2 pe-3', cell: row => <><bdi>{row.name}</bdi><span className="block text-xs font-mono text-[var(--muted)]">{row.workspaceId}</span></> },
          { header: t('adminAiCostsPanel.month'), className: 'py-2 pe-3', cell: () => <bdi>{current.report!.month}</bdi> },
          { header: t('adminAiCostsPanel.providerCost'), className: 'py-2 pe-3 font-mono', cell: row => number(row.providerCostCents) },
          { header: t('adminAiCostsPanel.chargedCredits'), className: 'py-2 pe-3 font-mono', cell: row => number(row.chargedCredits) },
          { header: t('adminAiCostsPanel.turns'), className: 'py-2', cell: row => <>{row.turns}{row.unpricedTurns > 0 && <span className="block text-xs text-[var(--warn)]">{t('adminAiCostsPanel.unpricedTurns', { count: row.unpricedTurns })}</span>}</> },
        ]}
      />
    </div>}
  </section>;
}

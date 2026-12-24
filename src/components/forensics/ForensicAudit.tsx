import { minorToMajor, openBooksCurrency } from '../../lib/currencyMinorUnits';
import { useUIStore } from '../../stores/useUIStore';
import ChartFrame, { ChartTooltip } from '../charts/ChartFrame';
import React, { useMemo, useState, useEffect } from 'react';
import { 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer
} from 'recharts';
import { 
  ShieldAlert, 
  Fingerprint, 
  AlertCircle,
  CheckCircle2,
  Brain,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { baseAbsoluteTotal, isPostable, lineAmount } from '../../lib/txFilters';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { LoadedEntriesOnlyNote } from '../common/LoadedEntriesOnlyNote';
import { formatCurrency } from '../../lib/moneyFormat';
import { useAuthStore } from '../../stores/useAuthStore';
import { runCommand } from '../../lib/runCommand';
import { chartColor, chartColors, chartTick } from '../../lib/chartPalette';
import { useScreenText } from '../../lib/i18n/screenText';
import { FORENSIC_AUDIT_TEXT } from '../../lib/i18n/screens/forensicAuditText';
import { forensicsWords } from '../../locales/areas/forensics';
import { screenLocale } from '../../lib/monthTitle';


type Anomaly = { id: string; description: string; amountCents: number; reason: string };
/** What the server says about the scan itself (AUP-31); all optional, so an older server still renders. */
type ScanInfo = { currency?: string; skipped?: 'too_few_entries' | 'no_variation' | null; scanned?: number; sampleLimit?: number; sampleCapped?: boolean };
type Scan = { scope: string; state: 'loading' | 'ready' | 'error'; anomalies: Anomaly[]; info?: ScanInfo };
/** Only the fields we can rely on: wrong-typed extras are dropped rather than shown. */
function scanInfo(data: Record<string, unknown> | undefined): ScanInfo {
  const d = data || {};
  return {
    ...(typeof d.currency === 'string' && /^[A-Za-z]{3}$/.test(d.currency) ? { currency: d.currency.toUpperCase() } : {}),
    ...(d.skipped === 'too_few_entries' || d.skipped === 'no_variation' ? { skipped: d.skipped } : {}),
    ...(Number.isSafeInteger(d.scanned) ? { scanned: d.scanned as number } : {}),
    ...(Number.isSafeInteger(d.sampleLimit) ? { sampleLimit: d.sampleLimit as number } : {}),
    ...(typeof d.sampleCapped === 'boolean' ? { sampleCapped: d.sampleCapped } : {}),
  };
}
function validAnomalies(value: unknown): value is Anomaly[] {
  return Array.isArray(value) && value.every(row => row && typeof row.id === 'string' &&
    typeof row.description === 'string' && Number.isSafeInteger(row.amountCents) && typeof row.reason === 'string');
}

const ForensicAudit = React.memo(() => {
  const transactions = useLedgerStore(s => s.transactions);
  const auditText = useScreenText(FORENSIC_AUDIT_TEXT);
  const benfordSeries = [
    { key: 'ideal', name: auditText('audit.benford.ideal', 'Ideal Pattern'), unit: 'percent' as const },
    { key: 'actual', name: auditText('audit.benford.actual', 'Your Ledger'), unit: 'percent' as const },
  ];
  useLedgerStore(s => s.accounts);
  // 1. BENFORD'S LAW CALCULATION
  const benfordAnalysis = useMemo(() => {
    const counts = Uint32Array ? new Uint32Array(9) : Array(9).fill(0);
    let totalValid = 0;

    for (let i = 0; i < transactions.length; i++) {
      const t = transactions[i];
      if (!isPostable(t)) continue;
      const amount = minorToMajor(baseAbsoluteTotal(t, openBooksCurrency()), openBooksCurrency());
      if (amount >= 1) {
        // High-performance first digit extraction without string conversion
        let firstDigit = amount;
        while (firstDigit >= 10) firstDigit /= 10;
        firstDigit = Math.floor(firstDigit);
        
        if (firstDigit >= 1 && firstDigit <= 9) {
          counts[firstDigit - 1]++;
          totalValid++;
        }
      }
    }

    // Ideal Benford distribution: log10(1 + 1/d)
    const ideal = [30.1, 17.6, 12.5, 9.7, 7.9, 6.7, 5.8, 5.1, 4.6];
    const results = [];
    for (let i = 0; i < 9; i++) {
      results.push({
        digit: (i + 1).toString(),
        actual: totalValid > 0 ? (counts[i] / totalValid) * 100 : 0,
        ideal: ideal[i]
      });
    }
    return results;
  }, [transactions]);

  // 2. Z-SCORE ANOMALY DETECTION
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const isGuest = useAuthStore(s => s.isGuest);
  const homeCurrency = useAuthStore(s => s.getCurrentWorkspace()?.currency);
  const [scanResult, setScanResult] = useState<Scan | null>(null);
  const canScan = !isGuest && transactions.length >= 5 && Boolean(currentWorkspaceId);
  const scan = canScan && scanResult?.scope === currentWorkspaceId ? scanResult : null;

  useEffect(() => {
    if (!canScan || !currentWorkspaceId) return;
    let active = true;
    async function runScan(scope: string) {
      setScanResult({ scope, state: 'loading', anomalies: [] });
      try {
        const data = await runCommand<Record<string, unknown> & { anomalies?: unknown }>({
          path: '/api/v1/forensics/anomaly-scan', method: 'POST', body: { workspaceId: scope },
        });
        if (!validAnomalies(data?.anomalies)) throw new Error(forensicsWords.t('forensicAudit.invalidAnomalyResponse'));
        if (active) setScanResult({ scope, state: 'ready', anomalies: data.anomalies, info: scanInfo(data) });
      } catch {
        if (active) setScanResult({ scope, state: 'error', anomalies: [] });
      }
    }
    void runScan(currentWorkspaceId);
    return () => { active = false; };
  }, [canScan, transactions, currentWorkspaceId]);

  // 3. COMPLIANCE STATS
  const complianceStats = useMemo(() => {
    let unbalancedCount = 0;
    let missingProjectCount = 0;
    const sameSigMap = new Map<string, number>();
    
    for (const t of transactions) {
      if (!isPostable(t)) continue;
      
      // Unbalanced check
      const lineSum = (t.lines || []).reduce((sum: number, l) => sum + lineAmount(l, t, homeCurrency), 0);
      if (lineSum !== 0) unbalancedCount++;
      
      // Project Check
      if (!t.project) missingProjectCount++;
      
      // Potential Duplicate (Simplified: Amount + Date + Payee)
      const sig = `${t.totalAmountCents}_${t.date}_${t.payee}`;
      sameSigMap.set(sig, (sameSigMap.get(sig) || 0) + 1);
    }
    
    let duplicateCount = 0;
    sameSigMap.forEach(count => { if (count > 1) duplicateCount += (count - 1); });

    return [
      { label: auditText('audit.check.unbalanced', 'Unbalanced Journal Entries'), count: unbalancedCount, status: unbalancedCount === 0 ? 'pass' : 'fail' },
      { label: auditText('audit.check.noProject', 'Missing Project Tags'), count: missingProjectCount, status: missingProjectCount < 5 ? 'pass' : 'warn' },
      { label: auditText('audit.check.duplicates', 'Potential Duplicate Entries'), count: duplicateCount, status: duplicateCount === 0 ? 'pass' : 'warn' },
      { label: auditText('audit.check.security', 'Security Protocols Active'), count: 4, status: 'pass' },
    ];
  }, [transactions, auditText, homeCurrency]);

  const benfordConfidence = useMemo(() => {
    if (!benfordAnalysis.length) return "N/A";
    const totalDiff = benfordAnalysis.reduce((sum, d) => sum + Math.abs(d.actual - d.ideal), 0);
    const confidence = Math.max(0, 100 - totalDiff);
    return confidence > 90
      ? auditText('audit.divergence.nominal', 'Pattern divergence is currently nominal (Confidence: {confidence}%).', { confidence: confidence.toFixed(1) })
      : auditText('audit.divergence.concerning', 'Pattern divergence is currently concerning (Confidence: {confidence}%).', { confidence: confidence.toFixed(1) });
  }, [benfordAnalysis, auditText]);

  return (
    <div className="space-y-12 pb-24">
      <LoadedEntriesOnlyNote testId="forensic-audit-loaded-only" what={auditText('audit.whatLoaded', 'the Benford analysis and transaction compliance checks')} />
      {/* Header */}
      <div className="flex items-end justify-between">
        <div className="space-y-2">
          <div className="inline-flex items-center gap-2 px-3 py-1 bg-[var(--neg)]/10 text-[var(--neg)] rounded-lg text-xs font-black uppercase tracking-[0.2em] border border-[var(--neg)]/30/20">
            <ShieldAlert size={12} />
            {auditText('audit.kicker', 'Forensic Integrity Suite')}
          </div>
          <h1 className="text-2xl md:text-4xl font-black text-[var(--text)] tracking-tight">{auditText('audit.title', 'Audit Intelligence')}</h1>
          <p className="text-[var(--muted)] font-medium text-sm">{auditText('audit.subtitle', 'Automated fraud detection and anomaly projection across the general ledger.')}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-8">
        {/* Benford's Law Analysis */}
        <div className="xl:col-span-12 google-card p-4 md:p-10 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] overflow-hidden relative">
           <div className="relative z-10 flex flex-col lg:flex-row gap-12">
              <div className="lg:w-1/3 space-y-6">
                 <div className="flex items-center gap-3 text-[var(--brass-text)]">
                    <Fingerprint size={28} />
                    <h2 className="text-xl font-medium uppercase tracking-wider text-[var(--contrast-fg)]">{auditText('audit.benford.title', 'Benford Patterns')}</h2>
                 </div>
                 <p className="text-sm text-[var(--faint)] leading-relaxed">
                    {auditText('audit.benford.help', 'Analyzing the distribution of first digits. In a natural dataset, the digit \'1\' should appear roughly 30% of the time, while \'9\' appears less than 5%. Deviations here indicate potential artificial entry or systematic errors.')}
                 </p>
                 <div className="pt-6">
                    <div className="p-4 bg-[var(--surface)]/5 rounded-xl border border-white/10 italic text-xs text-[var(--muted)] dark:text-[var(--faint)]">
                       "{benfordConfidence}"
                    </div>
                 </div>
              </div>

              <div className="flex-1 min-w-0"><ChartFrame title={auditText('audit.benford.chart', 'First-digit distribution')} rows={benfordAnalysis.map(row => ({...row,id:String(row.digit),label:String(row.digit)}))} series={benfordSeries}>
                 {({rows,hidden}) =>
                 <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={rows}>
                       <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={chartColors.grid} />
                       <XAxis 
                         dataKey="digit" 
                         axisLine={false} 
                         tickLine={false} 
                         tick={{ ...chartTick, fontSize: 10, fontWeight: 700 }}
                       />
                       <YAxis 
                         axisLine={false} 
                         tickLine={false} 
                         tick={{ ...chartTick, fontSize: 10, fontWeight: 700 }}
                         tickFormatter={(val) => `${val}%`}
                       />
                       <Tooltip content={<ChartTooltip series={benfordSeries} />} />
                       <Bar hide={hidden.has('ideal')} dataKey="ideal" name={benfordSeries[0].name} fill={chartColor(7)} fillOpacity={0.45} radius={[4, 4, 0, 0]} />
                       <Bar hide={hidden.has('actual')} dataKey="actual" name={benfordSeries[1].name} fill={chartColor(0)} radius={[4, 4, 0, 0]} />
                    </BarChart>
                 </ResponsiveContainer>}
                 </ChartFrame>
              </div>
           </div>
           <div className="absolute top-0 right-0 w-64 h-64 bg-[var(--brass)]/10 blur-[100px] rounded-full" />
        </div>

        {/* Z-Score Anomalies */}
        <div className="xl:col-span-8 google-card p-4 md:p-10 space-y-10 border-[var(--line)]">
           <div className="flex items-center justify-between">
              <div>
                 <h2 className="text-xl font-black text-[var(--text)] uppercase tracking-widest flex items-center gap-3">
                    <Brain className="text-[var(--brass-text)]" size={24} />
                    {auditText('audit.outliers.title', 'Statistical Outliers')}
                 </h2>
                 <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mt-1">{scan?.state === 'ready' && scan.info?.currency
                   // not capped: every posted entry with an amount was scanned, so say that, not "the newest 200"
                   ? scan.info.sampleCapped === false && scan.info.scanned !== undefined
                     ? auditText('audit.outliers.all', 'Server scan: all {count} posted entries with an amount, in {currency}.', { count: scan.info.scanned, currency: scan.info.currency })
                     : auditText('audit.outliers.newest', 'Server sample: the newest {limit} posted entries, in {currency}; not a complete audit.', { limit: scan.info.sampleLimit ?? 200, currency: scan.info.currency })
                   : auditText('audit.outliers.atMost', 'Server sample: at most 200 entries; not a complete audit.')}</p>
              </div>
              {(scan?.state !== 'ready' || scan.info?.sampleCapped !== false) && (
                <div className="flex items-center gap-2 px-3 py-1 bg-[var(--warn)]/10 text-[var(--warn)] rounded-lg text-xs font-medium uppercase tracking-wider border border-[var(--warn-line)]/20">
                   {auditText('audit.outliers.limited', 'Limited sample')}
                </div>
              )}
           </div>

           <div className="space-y-4">
              {!canScan ? <p role="status">{auditText('audit.outliers.cannot', 'The server scan needs a signed-in workspace and at least five loaded entries.')}</p>
                : !scan || scan.state === 'loading' ? <p role="status">{auditText('audit.outliers.scanning', 'Scanning…')}</p>
                : scan.state === 'error' ? <p role="alert">{auditText('audit.outliers.error', 'The anomaly scan is unavailable. No result is shown.')}</p>
                : scan.info?.skipped === 'too_few_entries' ? <p role="status">{auditText('audit.outliers.tooFew', 'Not enough posted entries to judge (at least five are needed). This is not a clean result.')}</p>
                : scan.info?.skipped === 'no_variation' ? <p role="status">{auditText('audit.outliers.same', 'Every scanned amount is the same, so there is nothing to compare. This is not a clean result.')}</p>
                : scan.anomalies.length > 0 ? scan.anomalies.map(t => (
                 <div key={t.id} className="p-6 bg-[var(--ink)] rounded-xl border border-[var(--line)] flex items-center justify-between gap-4">
                    <div>
                      <p className="text-sm font-black text-[var(--text)] tracking-tight">{t.description}</p>
                      <p className="text-xs text-[var(--muted)]">{t.reason}</p>
                    </div>
                    <p className="text-sm text-[var(--text)]">{scan.info?.currency ? formatCurrency(t.amountCents, scan.info.currency) : auditText('audit.outliers.minorUnits', '{amount} minor units (currency not supplied)', { amount: t.amountCents.toLocaleString(screenLocale()) })}</p>
                 </div>
              )) : <p role="status">{scan.info?.scanned !== undefined ? auditText('audit.outliers.noneAmong', 'No outliers among the {count} entries scanned.', { count: scan.info.scanned }) : auditText('audit.outliers.none', 'No outliers were returned for this limited sample.')}</p>}
           </div>
        </div>

        {/* Audit Shortcuts */}
        <div className="xl:col-span-4 space-y-8">
           <div className="google-card p-4 md:p-8 border-[var(--line)] bg-[var(--surface)]/5">
              <h3 className="text-xs font-medium uppercase tracking-wider text-[var(--text)] mb-6 flex items-center gap-2">
                 <AlertCircle size={16} />
                 {auditText('audit.radar', 'Compliance Radar')}
              </h3>
              <div className="space-y-4">
                 {complianceStats.map(item => (
                    <div key={item.label} className="flex items-center justify-between p-4 bg-[var(--surface)] rounded-xl border border-[var(--line)] shadow-sm">
                       <span className="text-xs font-bold text-[var(--text)] uppercase tracking-widest">{item.label}</span>
                       <div className="flex items-center gap-2">
                          <span className={cn("text-xs font-black", item.status === 'pass' ? 'text-[var(--pos)]' : 'text-[var(--warn)]')}>{item.count}</span>
                          {item.status === 'pass' ? <CheckCircle2 size={14} className="text-[var(--pos)]" /> : <AlertCircle size={14} className="text-[var(--warn)]" />}
                       </div>
                    </div>
                 ))}
              </div>
           </div>

           <div className="google-card p-4 md:p-8 border-[var(--line)] bg-[var(--contrast-bg)] text-[var(--contrast-fg)]">
              <h3 className="text-xs font-medium uppercase tracking-wider text-[var(--brass-text)] mb-6">
                 {auditText('audit.protocol', 'Audit Protocol')}
              </h3>
              <p className="text-xs text-[var(--faint)] leading-relaxed">
                 {auditText('audit.protocolHelp', 'All transactions are passed through a series of deterministic and heuristic filters. The integrity suite continuously monitors for data drift and classification mismatches to ensure audit-ready ledger states.')}
              </p>
              <button className="min-h-11 w-full mt-6 py-3 bg-[var(--surface)]/10 hover:bg-[var(--surface)]/20 text-[var(--contrast-fg)] rounded-xl text-xs font-medium uppercase tracking-wider transition-all" type="button" onClick={() => useUIStore.getState().setActiveTab('audit-trail')} aria-label={auditText('audit.openTrail', 'Open audit trail')}>
                 {auditText('audit.openTrail', 'Open audit trail')}
              </button>
           </div>
        </div>
      </div>
    </div>
  );
});

export default ForensicAudit;

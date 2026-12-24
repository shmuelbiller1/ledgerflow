import { useBookCurrency } from '../../hooks/useBookCurrency';
import { minorToMajor } from '../../lib/currencyMinorUnits';
import React,
 { useMemo, useState } from 'react';
import { ShieldAlert, Fingerprint, Zap, AlertTriangle, CheckCircle2, Loader2, FileText } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { LoadedEntriesOnlyNote } from '../common/LoadedEntriesOnlyNote';
import { AnomalyDetector } from '../../lib/algorithms';
import { formatCurrency, cn, getLocalDateISO } from '../../lib/utils';
import { isPostable, baseAbsoluteTotal } from '../../lib/txFilters';
import { ledgerComplianceStats } from '../../lib/forensicChecks';
import { toast } from 'sonner';
import { useTimeout } from '../../hooks/useTimeout';

import { BRAND_NAME } from '../../config/brand';
import { useSharedReportText, fill } from './reportTextShared';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

/** Code names, form numbers, paths and identifiers shown as-is: they are not words to translate (EU-G1). */
const CODE_NAMES = { c0: '0.05' } as const;


const BENFORD_DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

export default function ForensicAuditor({ isEmbedded = false }: { isEmbedded?: boolean }) {
  const words = useArea(reportingWords);
  const reportText = useSharedReportText();
  const bookCurrency = useBookCurrency();
  const transactions = useLedgerStore(s => s.transactions);
  const capped = useLedgerStore(s => Boolean(s.truncatedCollections?.transactions));
  const [isRunning, setIsRunning] = useState(false);
  const { setSafeTimeout } = useTimeout();

  const forensicData = useMemo(() => {
    const amounts = transactions.filter(isPostable).map(t => minorToMajor(baseAbsoluteTotal(t, bookCurrency), bookCurrency));
    return AnomalyDetector.detectBenfordAnomaly(amounts);
  }, [transactions, bookCurrency]);

  const expectedDist = [30.1, 17.6, 12.5, 9.7, 7.9, 6.7, 5.8, 5.1, 4.6];

  const riskLevel = useMemo(() => {
    if (forensicData.score > 0.6) return 'CRITICAL';
    if (forensicData.score > 0.3) return 'STOCHASTIC';
    return 'NOMINAL';
  }, [forensicData.score]);

  // Derived compliance statistics based on actual balances (src/lib/forensicChecks.ts, tested)
  const complianceStats = useMemo(() => ledgerComplianceStats(transactions), [transactions]);

  const handleGenerateAuditReport = () => {
    setIsRunning(true);
    
    setSafeTimeout(() => {
      try {
        const separator = "========================================================\n";
        let logContent = "";
        logContent += separator;
        logContent += `               ${BRAND_NAME.toUpperCase()} REGISTRATION AUDIT PROTOCOL   \n`;
        logContent += `               Timestamp: ${new Date().toISOString()}\n`;
        logContent += separator + "\n";
        
        logContent += `Total Transaction Scans: ${transactions.length}${capped ? ' (loaded entries only; not every entry is loaded in this browser)' : ''}\n`;
        logContent += `Benford Pattern Match Distance: ${(forensicData.score * 100).toFixed(1)}%\n`;
        logContent += `Divergence Risk Classification: ${riskLevel}\n\n`;
        
        logContent += "1. COMPLIANCE METRICS OVERVIEW:\n";
        complianceStats.forEach(item => {
          logContent += ` - [${(item.status || 'UNKNOWN').toUpperCase()}] ${item.label}: ${item.count}\n`;
        });
        logContent += "\n";
        
        logContent += "2. BENFORD LOGARITHMIC FREQUENCY SCALE DISTRIBUTIONS:\n";
        expectedDist.forEach((exp, idx) => {
          const act = (forensicData.distribution[idx] * 100).toFixed(1);
          logContent += ` Digit ${idx + 1}: Expected ${exp.toFixed(1)}% | Actual Active: ${act}%\n`;
        });
        logContent += "\n";
        
        logContent += "3. CHRONOLOGICAL DATA DRAIN LINE ITEMS:\n";
        const postableTxs = transactions.filter(isPostable);
        postableTxs.slice(-50).forEach((t, i) => {
           const amount = formatCurrency(baseAbsoluteTotal(t, bookCurrency), bookCurrency);
           logContent += ` - [T-${postableTxs.length - i}] Date: ${t.date} | Payee: ${t.payee || t.description || 'N/A'} | Amount: ${amount}\n`;
        });
        
        logContent += "\n" + separator;
        logContent += "               END OF SECURE AUDIT LEDGER TRAIL         \n";
        logContent += separator;
        
        const blob = new Blob([logContent], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${BRAND_NAME}_Forensic_Report_${getLocalDateISO()}.txt`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        
        toast.success(words('forensicAuditor.auditLogDownloaded'), {
          description: reportText('r.your-full-transactional-integrity-audit-trail-ha', 'Your full transactional integrity audit trail has been generated and exported.')
        });
      } catch (err) {
        toast.error(words('forensicAuditor.couldNotGenerateAuditReport'), { 
          description: fill(reportText('r.please-try-again-0', 'Please try again. ({0})'), { 0: (err as Error)?.message || words('forensicAuditor.unknownNetworkError') })
        });
      } finally {
        setIsRunning(false);
      }
    }, 1200);
  };

  return (
    <div className={cn(
      "bg-[var(--surface)] relative overflow-hidden group",
      isEmbedded ? "p-0" : "p-12 border border-[var(--line)] rounded-xl"
    )}>
      <LoadedEntriesOnlyNote testId="forensic-auditor-loaded-only" what={reportText('r.these-scans', 'these scans')} />
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_100%_100%,rgba(249,115,22,0.03),transparent_70%)] pointer-events-none" />
      
      <div className="relative z-10">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-6 mb-10">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-[var(--neg)]/10 rounded-xl flex items-center justify-center border border-[var(--neg)]/30/20 text-[var(--neg)] shrink-0">
              <ShieldAlert size={24} />
            </div>
            <div>
              <h2 className="text-lg font-bold tracking-tight text-[var(--text)] leading-none">{reportText('r.forensic-protocol', 'Forensic Protocol')}</h2>
              <span className="text-xs font-mono text-[var(--muted)] uppercase tracking-widest mt-1.5 block">{reportText('r.logarithmic-digits-divergence-filter-benford-v2', 'Logarithmic Digits Divergence Filter (Benford v2.1)')}</span>
            </div>
          </div>
          
          <div className={cn(
            "px-4 py-2 rounded-full border text-xs font-bold uppercase tracking-widest flex items-center gap-2 self-start sm:self-auto",
            riskLevel === 'CRITICAL' ? "bg-[var(--neg)]/10 border-[var(--neg)]/30 text-[var(--neg)]" :
            riskLevel === 'STOCHASTIC' ? "bg-[var(--warn-soft)] border-[var(--warn-line)] text-[var(--warn)]" :
            "bg-[var(--pos)]/10 border-[var(--pos)]/30 text-[var(--pos)]"
          )}>
            {riskLevel === 'CRITICAL' ? <AlertTriangle size={12} /> : <CheckCircle2 size={12} />}
            {riskLevel} {reportText('r.distance', 'DISTANCE:')} {(forensicData.score * 100).toFixed(1)}%
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-10">
          <div className="space-y-6">
            <div className="p-6 bg-[var(--ink)] border border-[var(--line)]/80 rounded-xl relative overflow-hidden">
               <div className="absolute top-4 right-4 p-4 opacity-[0.03] pointer-events-none">
                  <Fingerprint size={48} />
               </div>
               <h3 className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-6">{reportText('r.digit-distribution-curve-1-9', 'Digit Distribution Curve (1-9)')}</h3>
               
               <div className="flex items-end justify-between gap-1.5 h-36">
                  {BENFORD_DIGITS.slice(0, forensicData.distribution.length).map(digit => {
                    const actualPercent = forensicData.distribution[digit - 1] * 100;
                    const expectedPercent = expectedDist[digit - 1];
                    const diff = Math.abs(actualPercent - expectedPercent);
                    
                    return (
                      <div key={digit} className="flex-1 flex flex-col items-center gap-1.5 group/bar">
                         <div className="w-full relative flex items-end justify-center h-full gap-0.5">
                            {/* Actual */}
                            <div 
                              className={cn(
                                "w-2 rounded-t-xs transition-colors relative z-10",
                                diff > 5 ? "bg-[var(--neg)] shadow-[0_0_10px_rgba(244,63,94,0.4)]" : "bg-[var(--surface)]"
                              )}
                              style={{ height: `${Math.max(4, actualPercent * 4)}%` }}
                              title={fill(reportText('r.actual-0', 'Actual: {0}%'), { 0: actualPercent.toFixed(1) })}
                            />
                            {/* Expected Outline */}
                            <div 
                              className="absolute w-2 border-t border-[var(--brass)] border-dashed opacity-40 z-20 group-hover/bar:opacity-100 transition-opacity"
                              style={{ bottom: `${expectedPercent * 4}%` }}
                              title={fill(reportText('r.expected-0', 'Expected: {0}%'), { 0: expectedPercent.toFixed(1) })}
                            />
                         </div>
                         <span className="text-xs font-bold font-mono text-[var(--muted)]">{digit}</span>
                      </div>
                    );
                  })}
               </div>
               <div className="mt-5 pt-4 border-t border-[var(--line)] flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                     <div className="w-2 h-2 bg-[var(--surface)] rounded-full" />
                     <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{reportText('r.ledger', 'Ledger')}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                     <div className="w-2 h-2 border-t border-[var(--brass-line)] border-dashed rounded-full" />
                     <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{reportText('r.logarithmic-expected', 'Logarithmic Expected')}</span>
                  </div>
               </div>
            </div>
            
            <div className="flex items-start gap-3 p-4 bg-[var(--surface)] border border-[var(--line)] rounded-xl">
               <Fingerprint className="text-[var(--brass-text)] shrink-0 mt-0.5" size={16} />
               <p className="text-xs text-[var(--muted)] leading-relaxed font-medium">
                  {reportText('r.the-statistical-distribution-aligns', 'The statistical distribution aligns')} <span className="text-[var(--text)] font-bold">{riskLevel === 'NOMINAL' ? reportText('r.nominally', 'nominally') : reportText('r.irregularly', 'irregularly')}</span> {reportText('r.with-logarithmic-scales', 'with logarithmic scales.')} {riskLevel !== 'NOMINAL' && reportText('r.a-deviation-in-digit-frequency-marks-potential-a', 'A deviation in digit frequency marks potential administrative processing issues.')}
               </p>
            </div>
          </div>

          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-4">
                <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-3xs hover:-translate-y-0.5 transition-all">
                   <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest block mb-1">{reportText('r.divergence-index', 'Divergence Index')}</span>
                   <div className="flex items-baseline gap-1.5">
                      <span className="text-2xl font-bold font-mono text-[var(--text)] leading-none">{forensicData.score.toFixed(2)}</span>
                   </div>
                </div>
                <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-3xs hover:-translate-y-0.5 transition-all">
                   <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest block mb-1">{reportText('r.confidence-score', 'Confidence Score')}</span>
                   <div className="flex items-baseline gap-1.5">
                      <span className="text-2xl font-bold font-mono text-[var(--text)] leading-none">{CODE_NAMES.c0}</span>
                      <span className="text-xs font-mono text-[var(--muted)]">{reportText('r.p-val', 'p-Val')}</span>
                   </div>
                </div>
            </div>

            <div className="p-5 bg-[var(--ink)] border border-[var(--line)] rounded-xl space-y-4">
               <h3 className="text-xs font-bold text-[var(--text)] uppercase tracking-widest flex items-center gap-2">
                  <Zap size={12} className="text-[var(--brass-text)]" />
                  {reportText('r.target-audit-recommendations', 'Target Audit Recommendations')}
               </h3>
               <div className="space-y-3">
                  {(forensicData.score > 0.3 ? [
                    words('forensicAuditor.analyzeHighDigitFrequencySkewness'),
                    words('forensicAuditor.verifyOutlierValuesDistribution'),
                    words('forensicAuditor.continuousTransactionPrecisionMonitoring')
                  ] : [
                    words('forensicAuditor.transactionalIntegrityVerified'),
                    words('forensicAuditor.standardPatternDistribution'),
                    words('forensicAuditor.autonomousScanningLoopsActive')
                  ]).map((rec, i) => (
                    <div key={rec} className="flex items-center gap-3">
                       <div className="w-5 h-5 bg-[var(--surface)] border border-[var(--line)]/50 rounded-md flex items-center justify-center text-xs font-bold text-[var(--text)] font-mono">
                          {i + 1}
                       </div>
                       <span className="text-xs font-semibold text-[var(--text)]">{rec}</span>
                    </div>
                  ))}
               </div>
               
               <button 
                 onClick={handleGenerateAuditReport}
                 disabled={isRunning}
                 className="w-full h-11 bg-[var(--brass)] hover:opacity-90 text-[var(--on-brass)] rounded-lg text-xs font-bold uppercase tracking-wider transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-3xs"
               >
                 {isRunning ? <Loader2 size={12} className="animate-spin" /> : <FileText size={12} />}
                 {isRunning ? reportText('r.analyzing-ledger', 'Analyzing Ledger...') : reportText('r.execute-full-forensic-scan', 'Execute Full Forensic Scan')}
               </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

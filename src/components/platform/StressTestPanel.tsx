
import { Terminal, ShieldCheck, Cpu, Wrench, Play } from 'lucide-react';

import { cn } from '../../lib/utils';

import { withOccurrenceKeys } from './SystemCommandCenterShared';
import type { SystemCommandCenterModel } from './SystemCommandCenter';
import { adminWords } from '../../locales/areas/admin';
import { useArea } from '../../locales/useArea';
import { screenLocale } from '../../lib/monthTitle';
export function StressTestPanel({ model }: { model: SystemCommandCenterModel }) {
 const t = useArea(adminWords);
 const { simulatedLogs, setSimulatedLogs, handleTriggerStressEvent, liveErrors } = model;
 return (<div className="space-y-6">
            {/* Stress Test Generator Panel */}
            <div className="bg-[var(--contrast-bg)] border border-[var(--line)] text-[var(--contrast-fg)] rounded-xl p-4 md:p-8 shadow-lg relative overflow-hidden">
              <div className="absolute inset-0 technical-grid opacity-[0.03] pointer-events-none" />
              <div className="flex items-center gap-3 mb-4 pb-2 border-b border-white/10">
                <Wrench aria-hidden="true" className="text-[var(--neg)] animate-spin-slow" size={18} />
                <h2 className="text-sm font-black uppercase tracking-wider text-[var(--neg)]">{t('stressTestPanel.stressTestInjector')}</h2>
              </div>
              <p className="text-xs text-[var(--contrast-fg)]/50 uppercase font-black mb-4 leading-relaxed">
                {t('stressTestPanel.manuallyDispatchSyntheticTestRequests')}
              </p>
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => handleTriggerStressEvent('normal_gemini')}
                  className="w-full py-2.5 bg-[var(--surface)]/5 hover:bg-[var(--surface)]/10 rounded-xl text-xs font-black uppercase text-[var(--contrast-fg)] hover:text-[var(--brass-text)] transition-all text-left px-4 flex items-center justify-between"
                >
                  <span>1. POST /gemini/summarize (200 OK)</span>
                  <Play aria-hidden="true" size={10} className="text-[var(--brass-text)]" />
                </button>
                <button
                  type="button"
                  onClick={() => handleTriggerStressEvent('quota_low')}
                  className="w-full py-2.5 bg-[var(--warn)]/10 hover:bg-[var(--warn)]/20 rounded-xl text-xs font-black uppercase text-[var(--warn)] border border-[var(--warn-line)]/20 transition-all text-left px-4 flex items-center justify-between"
                >
                  <span>2. GET /transactions/ledger_audit (429 Rate Exceeded)</span>
                  <Play aria-hidden="true" size={10} className="text-[var(--warn)] animate-pulse" />
                </button>
                <button
                  type="button"
                  onClick={() => handleTriggerStressEvent('db_timeout')}
                  className="w-full py-2.5 bg-[var(--neg)]/10 hover:border-[var(--neg)] rounded-xl text-xs font-black uppercase text-[var(--neg)] border border-[var(--neg)]/30 transition-all text-left px-4 flex items-center justify-between"
                >
                  <span>3. GET /admin/telemetry (503 Service Unavailable)</span>
                  <Play aria-hidden="true" size={10} className="text-[var(--neg)] animate-pulse" />
                </button>
              </div>
            </div>

            {/* Diagnostic Logs Panel */}
            <div className="bg-[var(--surface)] border border-[var(--line)] rounded-xl p-4 md:p-8 shadow-3xs flex flex-col h-[520px]">
              <div className="flex items-center justify-between pb-4 border-b border-[var(--line)] mb-4">
                <div className="flex items-center gap-3">
                  <Terminal aria-hidden="true" size={18} className="text-[var(--brass-text)] animate-pulse" />
                  <h2 className="text-base font-black uppercase tracking-tight italic text-[var(--text)]">{t('stressTestPanel.eventLoggingStream')}</h2>
                </div>
                <div className="flex h-2.5 w-2.5 relative">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--brass)] opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[var(--brass)]"></span>
                </div>
              </div>

              {/* Log filter toggles */}
              <div className="flex gap-1 mb-4 bg-[var(--surface)] p-1 rounded-xl">
                <span role="status"

                  className="flex-1 py-1 text-xs font-black uppercase tracking-wider rounded-lg bg-[var(--surface)] text-[var(--text)] shadow-3xs"
                 aria-label={t('stressTestPanel.latestEvents', { count: liveErrors.length })}>
                  {t('stressTestPanel.latestEvents2', { count: liveErrors.length })}
                </span>
                {simulatedLogs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSimulatedLogs([])}
                    className="px-2 py-1 text-xs font-black uppercase tracking-wider rounded-lg text-[var(--neg)] hover:bg-[var(--neg)]/10 transition"
                  >
                    {t('stressTestPanel.clearSim')}
                  </button>
                )}
              </div>

              <div className="flex-1 overflow-y-auto pr-2 custom-scrollbar space-y-3 font-mono text-xs">
                {liveErrors.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-[var(--muted)] opacity-50 gap-2 text-center p-4">
                    <ShieldCheck aria-hidden="true" size={36} className="text-[var(--pos)]" />
                    <p className="text-xs font-black uppercase tracking-wider text-[var(--text)]">{t('stressTestPanel.auditPipelineEmpty')}</p>
                    <p className="text-xs lowercase max-w-[170px]">{t('stressTestPanel.invokeClientEndpointsStreamEvent')}</p>
                  </div>
                ) : (
                  withOccurrenceKeys(liveErrors, log => log.id || JSON.stringify([log.timestamp, log.method, log.path, log.statusCode, log.ip, log.apiKeyUsed])).map(({ item: log, key }) => {
                    const isError = log.statusCode >= 500;
                    const isWarning = log.statusCode === 429;
                    return (
                      <div
                        key={key}
                        className={cn(
                          "p-4 border rounded-xl relative overflow-hidden shadow-3xs transition-all",
                          isError ? "bg-[var(--neg)]/10 border-[var(--neg)]/30" :
                          isWarning ? "bg-[var(--warn-soft)] border-[var(--warn-line)]" :
                          "bg-[var(--ink)] border-[var(--line)]"
                        )}
                      >
                        <div className="flex justify-between items-center mb-2">
                          <span className={cn(
                            "text-xs font-bold px-1.5 py-0.5 rounded-md border",
                            isError ? "bg-[var(--neg)]/10 text-[var(--neg)] border-[var(--neg)]/30" :
                            isWarning ? "bg-[var(--warn-soft)] text-[var(--warn)] border-[var(--warn-line)]" :
                            "bg-[var(--brass-soft)] text-[var(--brass-text)] border-[var(--brass-line)]"
                          )}>
                            {log.simulated ? t('stressTestPanel.httpSimulated', { statusCode: log.statusCode }) : `${t('stressTestPanel.http', { statusCode: log.statusCode })} `}
                          </span>
                          <span className="text-[var(--muted)] text-xs uppercase font-bold">
                            {new Date(log.timestamp).toLocaleTimeString(screenLocale())}
                          </span>
                        </div>
                        <div className="mb-2 font-black text-[var(--text)] break-all leading-tight text-xs">
                          <span className={cn(
                            "font-bold mr-1.5",
                            isError ? "text-[var(--neg)]" : isWarning ? "text-[var(--warn)]" : "text-[var(--brass-text)]"
                          )}>{log.method}</span> {log.path}
                        </div>
                        <div className="space-y-0.5 text-xs text-[var(--muted)] font-semibold uppercase tracking-wider pt-1.5 border-t border-[var(--line)]">
                          <div>{t('stressTestPanel.sourceNode', { ip: log.ip })}</div>
                          <div className="truncate">{t('stressTestPanel.clientRef', { apiKeyUsed: log.apiKeyUsed ?? '' })}</div>
                        </div>
                      </div>
                    );
                  })
                )}
                {simulatedLogs.length > 0 && (
                  <div role="region" aria-label={t('stressTestPanel.simulatedTestEvents')} className="space-y-2 border-t border-dashed border-[var(--line)] pt-3">
                    <p className="text-xs font-bold uppercase tracking-wider text-[var(--warn)]">{t('stressTestPanel.simulatedTestEventsLocalOnly')}</p>
                    {withOccurrenceKeys(simulatedLogs, log => log.id || JSON.stringify([log.timestamp, log.method, log.path, log.statusCode, log.ip, log.apiKeyUsed])).map(({ item: log, key }) => (
                      <div key={key} className="p-3 border border-dashed border-[var(--warn-line)] rounded-xl bg-[var(--warn-soft)]">
                        <div className="flex justify-between items-center mb-1">
                          <span className="text-xs font-bold px-1.5 py-0.5 rounded-md border bg-[var(--warn)]/10 text-[var(--warn)] border-[var(--warn-line)]">{t('stressTestPanel.httpSimulated', { statusCode: log.statusCode })}</span>
                          <span className="text-[var(--muted)] text-xs">{new Date(log.timestamp).toLocaleTimeString(screenLocale())}</span>
                        </div>
                        <div className="font-black text-[var(--text)] break-all text-xs">{log.method} {log.path}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Platform spec box */}
            <div className="bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl p-4 md:p-8 relative overflow-hidden group">
              <div className="absolute technical-grid inset-0 opacity-[0.05]" />
              <Cpu aria-hidden="true" size={32} className="text-[var(--pos)] mb-4" />
              <h3 className="text-lg font-black tracking-tight italic uppercase mb-1">{t('stressTestPanel.decentralizedTrustHook')}</h3>
              <p className="text-xs font-medium text-[var(--contrast-fg)]/40 leading-relaxed uppercase tracking-widest leading-loose">
                {t('stressTestPanel.realTimeCryptographicPipelineAudits')}
              </p>
            </div>
          </div>);
}

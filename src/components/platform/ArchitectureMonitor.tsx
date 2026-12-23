
import React, { useMemo } from 'react';
import { motion } from 'motion/react';
import { Database, Activity, Brain, Settings, FileText, Component, Zap, GitCommit, Code } from 'lucide-react';
import { APP_TABS, SETTINGS_TABS_REGISTRY, REPORT_TABS_REGISTRY, INTELLIGENCE_TABS_REGISTRY, ANALYTICAL_LENSES_REGISTRY, DASHBOARD_KPI_REGISTRY, SYSTEM_COMMANDS } from '../../config/registry';
import { adminWords } from '../../locales/areas/admin';
import { useArea } from '../../locales/useArea';

export default function ArchitectureMonitor(_props: { layerStatus?: unknown[] }) {
  const t = useArea(adminWords);
  
  const structureNodes = useMemo(() => [
    {
      id: 'core_apps',
      name: t('architectureMonitor.coreApplications'),
      count: APP_TABS.length,
      icon: Component,
      color: 'text-[var(--brass-text)]',
      bg: 'bg-[var(--brass-soft)]',
      border: 'border-[var(--brass-line)]',
      desc: t('architectureMonitor.mainOperationsWorkflows')
    },
    {
      id: 'intelligence',
      name: t('architectureMonitor.intelligenceEngine'),
      count: INTELLIGENCE_TABS_REGISTRY.length + ANALYTICAL_LENSES_REGISTRY.length,
      icon: Brain,
      color: 'text-[var(--brass-text)]',
      bg: 'bg-[var(--brass-soft)]',
      border: 'border-[var(--brass-line)]',
      desc: t('architectureMonitor.aiCopilotAnalyticalLenses')
    },
    {
      id: 'reports',
      name: t('architectureMonitor.reportingSuite'),
      count: REPORT_TABS_REGISTRY.length,
      icon: FileText,
      color: 'text-[var(--pos)]',
      bg: 'bg-[var(--pos)]/10',
      border: 'border-[var(--pos)]/30',
      desc: t('architectureMonitor.financialOperationalReports')
    },
    {
      id: 'settings',
      name: t('architectureMonitor.systemConfig'),
      count: SETTINGS_TABS_REGISTRY.length,
      icon: Settings,
      color: 'text-[var(--muted)]',
      bg: 'bg-[var(--ink)]',
      border: 'border-[var(--line)]',
      desc: t('architectureMonitor.platformWorkspaceSettings')
    },
    {
      id: 'kpis',
      name: t('architectureMonitor.kpiMetrics'),
      count: DASHBOARD_KPI_REGISTRY.length,
      icon: Activity,
      color: 'text-[var(--warn)]',
      bg: 'bg-[var(--warn-soft)]',
      border: 'border-[var(--warn-line)]',
      desc: t('architectureMonitor.dynamicDashboardIndicators')
    },
    {
      id: 'commands',
      name: t('architectureMonitor.commandPalette'),
      count: SYSTEM_COMMANDS.length,
      icon: Zap,
      color: 'text-[var(--brass-text)]',
      bg: 'bg-[var(--brass-soft)]',
      border: 'border-[var(--brass-line)]',
      desc: t('architectureMonitor.omniSearchCommands')
    }
  ], [t]);

  const totalModules = structureNodes.reduce((acc, curr) => acc + curr.count, 0);

  return (
    <div className="p-6 md:p-8 bg-[var(--ink)] rounded-xl border border-[var(--line)] relative overflow-hidden">
      <div className="absolute top-0 right-0 p-4 md:p-8 z-20">
        <div className="flex items-center gap-2 px-3 py-1 bg-[var(--pos)]/10 text-[var(--pos)] rounded-full border border-[var(--pos)]/30 h-fit shadow-sm">
          <div className="w-1.5 h-1.5 bg-[var(--pos)] rounded-full animate-pulse" />
          <span className="text-xs font-bold uppercase tracking-widest">{t('architectureMonitor.architectureStable')}</span>
        </div>
      </div>
      
      <div className="relative z-10 flex flex-col items-center gap-8 pt-4">
        {/* Core State Engine */}
        <motion.div 
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-sm"
        >
          <div className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-2xl relative overflow-hidden group">
            <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-[var(--brass)]/40 via-[var(--line)] to-[var(--line)] pointer-events-none" />
            <div className="relative z-10 flex flex-col items-center text-center">
              <div className="w-14 h-14 bg-[var(--brass)]/20 text-[var(--brass-text)] rounded-2xl border border-[var(--brass)]/30 flex items-center justify-center mb-4">
                <Database size={28} />
              </div>
              <h3 className="text-xs font-black uppercase tracking-[0.3em] text-[var(--brass-text)] mb-1">{t('architectureMonitor.stateMachine')}</h3>
              <h2 className="text-xl font-bold text-[var(--text)] tracking-tight">{t('architectureMonitor.zustandCentralStore')}</h2>
              <p className="text-xs text-[var(--muted)] mt-2">{t('architectureMonitor.singleSourceIntegrityUiState')}</p>
            </div>
          </div>
        </motion.div>

        
        {/* Data Access Layer (DAL) */}
        <div className="w-px h-8 bg-gradient-to-b from-[var(--line)] to-[var(--line)] relative">
           <motion.div 
             animate={{ y: [0, 32] }}
             transition={{ duration: 1, repeat: Infinity, ease: "linear" }}
             className="absolute top-0 -left-1 w-2.5 h-2.5 bg-[var(--brass)] rounded-full shadow-[0_0_10px_rgba(99,102,241,0.6)]"
           />
        </div>

        <motion.div 
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          className="w-full max-w-sm"
        >
          <div className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-sm relative overflow-hidden group hover:border-[var(--pos)]/30 transition-all">
            <div className="relative z-10 flex flex-col items-center text-center">
              <div className="w-12 h-12 bg-[var(--pos)]/10 text-[var(--pos)] rounded-2xl border border-[var(--pos)]/30 flex items-center justify-center mb-4 shadow-inner">
                <Database size={24} />
              </div>
              <h3 className="text-xs font-black uppercase tracking-[0.3em] text-[var(--pos)] mb-1">{t('architectureMonitor.dataAccessLayerDal')}</h3>
              <h2 className="text-lg font-bold text-[var(--text)] tracking-tight">{t('architectureMonitor.supabasePostgres')}</h2>
              <p className="text-xs text-[var(--muted)] mt-2">{t('architectureMonitor.screensReadThroughSrcLib')}</p>
            </div>
          </div>
        </motion.div>

        {/* Data Flow Line 2 */}
  
        <div className="w-px h-12 bg-gradient-to-b from-[var(--line)] to-[var(--line)] relative">
           <motion.div 
             animate={{ y: [0, 48] }}
             transition={{ duration: 1.5, repeat: Infinity, ease: "linear" }}
             className="absolute top-0 -left-1 w-2.5 h-2.5 bg-[var(--brass)] rounded-full shadow-[0_0_10px_rgba(99,102,241,0.6)]"
           />
        </div>

        {/* Dynamic Registry Hub */}
        <motion.div 
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ delay: 0.2 }}
          className="w-full bg-[var(--surface)] p-8 rounded-xl border border-[var(--line)] shadow-xl"
        >
          <div className="flex items-center justify-between mb-8">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-[var(--brass-soft)] text-[var(--brass-text)] rounded-2xl flex items-center justify-center border border-[var(--brass-line)]">
                <GitCommit size={24} />
              </div>
              <div>
                <h2 className="text-lg font-bold text-[var(--text)] tracking-tight">{t('architectureMonitor.dynamicRegistryHub')}</h2>
                <p className="text-xs font-black uppercase tracking-widest text-[var(--muted)] mt-1">{t('architectureMonitor.totalActiveModules', { count: totalModules })}</p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
            {structureNodes.map((node, i) => (
              <motion.div 
                key={node.id}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.4 + (i * 0.05) }}
                className="p-5 border border-[var(--line)] bg-[var(--ink)] rounded-2xl flex flex-col gap-3 hover:border-[var(--brass-line)] hover:bg-[var(--surface)] transition-all hover:shadow-md group"
              >
                <div className="flex items-center justify-between">
                  <div className={"w-10 h-10 rounded-xl flex items-center justify-center border shadow-sm transition-colors " + node.bg + " " + node.color + " " + node.border}>
                    <node.icon size={18} />
                  </div>
                  <div className="px-2.5 py-1 bg-[var(--surface)] border border-[var(--line)] rounded-full shadow-sm text-xs font-bold text-[var(--text)]">
                    {t('architectureMonitor.nodes', { count: node.count })}
                  </div>
                </div>
                <div>
                  <h4 className="text-sm font-bold text-[var(--text)] tracking-tight">{node.name}</h4>
                  <p className="text-xs font-medium text-[var(--muted)] mt-0.5 leading-snug">{node.desc}</p>
                </div>
              </motion.div>
            ))}
          </div>
        </motion.div>

        {/* Extensibility Note */}
        <motion.div 
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.8 }}
          className="flex items-center gap-3 px-4 py-3 bg-[var(--brass-soft)] border border-[var(--brass-line)] rounded-2xl w-full"
        >
          <Code size={16} className="text-[var(--brass-text)]" />
          <p className="text-xs font-medium text-[var(--brass-text)]">
            <strong>{t('architectureMonitor.highlyExtensible')}</strong> {t('architectureMonitor.addingNewFeaturesSimplyRequires')} <code className="bg-[var(--surface)] px-1.5 py-0.5 rounded text-[var(--brass-text)] font-mono text-xs border border-[var(--brass-line)]">src/config/registry.tsx</code>{t('architectureMonitor.uiDynamicallyAdapts')}
          </p>
        </motion.div>

      </div>
    </div>
  );
}

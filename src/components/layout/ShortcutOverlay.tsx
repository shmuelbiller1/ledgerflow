
import React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { X, Command, Search, Activity, Zap, FileDown, Database, LayoutDashboard, List, Keyboard } from 'lucide-react';
import { useUIStore } from '../../stores/useUIStore';
import { ScreenShortcutHelp } from './ScreenShortcutHelp';
import { SHORTCUTS, isMacPlatform, shortcutLabel, type ShortcutId } from '../../config/shortcuts';
import { useDialog } from '../../hooks/useDialog';
import type { LucideIcon } from 'lucide-react';
import { APP_TABS, SETTINGS_TABS_REGISTRY, REPORT_TABS_REGISTRY, INTELLIGENCE_TABS_REGISTRY, ANALYTICAL_LENSES_REGISTRY } from '../../config/registry';
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';

interface ShortcutOverlayProps {
  isOpen: boolean;
  onClose: () => void;
}

const SHORTCUT_ICONS: Partial<Record<ShortcutId, LucideIcon>> = {
  palette: Search, quickEntry: Zap, overview: LayoutDashboard, transactions: List, ledger: Database,
  export: FileDown, import: Database, architecture: Command, shortcuts: Keyboard,
};

export default function ShortcutOverlay({ isOpen, onClose }: ShortcutOverlayProps) {
  const words = useArea(layoutWords);
  const language = useUIStore(s => s.language);
  const speedDials = useUIStore(s => s.speedDials);
  const [filterQuery, setFilterQuery] = React.useState('');

  const mac = isMacPlatform();
  const q = filterQuery.trim().toLowerCase();
  const shortcuts = SHORTCUTS.map(sc => ({ key: shortcutLabel(sc.keys[0], mac), desc: sc.label, icon: SHORTCUT_ICONS[sc.id] || Activity }))
    .filter(sc => !q || sc.desc.toLowerCase().includes(q) || sc.key.toLowerCase().includes(q));
  const { dialogProps, titleId } = useDialog(onClose, isOpen);

  const hasSpeedDials = speedDials && Object.keys(speedDials).length > 0;
  
  const ALL_TOOLS = [
    ...APP_TABS,
    ...SETTINGS_TABS_REGISTRY,
    ...REPORT_TABS_REGISTRY,
    ...INTELLIGENCE_TABS_REGISTRY,
    ...ANALYTICAL_LENSES_REGISTRY
  ];

  return (
    <AnimatePresence>
      {isOpen && (
        <div {...dialogProps} className="fixed inset-0 z-[100] flex items-center justify-center p-6">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-[var(--surface)]/60 backdrop-blur-md"
          />
          
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="relative w-full max-w-4xl bg-[var(--surface)] rounded-xl shadow-[0_32px_120px_-20px_rgba(0,0,0,0.5)] border border-[var(--line)] overflow-hidden flex flex-col max-h-[85vh]"
          >
            <div className="p-8 md:p-10 border-b border-[var(--line)] bg-[var(--ink)]/30 shrink-0">
              <div className="flex items-center justify-between">
                <div>
                  <h2 id={titleId} className="text-3xl font-black text-[var(--text)] tracking-tighter">{words('shortcutOverlay.keyboardShortcuts')}</h2>
                  <p className="text-xs text-[var(--muted)] font-bold uppercase tracking-widest mt-1">{words('shortcutOverlay.acceleratedKeyboardNavigation')}</p>
                </div>
                <button aria-label={words('notificationDrawer.close')} 
                  onClick={onClose}
                  className="w-12 h-12 rounded-full bg-[var(--surface)] border border-[var(--line)] flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] hover:border-[var(--line)] transition-all shadow-sm"
                ><X aria-hidden="true" size={20} /></button>
              </div>
            </div>
            
            <div className="flex-1 overflow-y-auto p-8 md:p-10 space-y-12">
              <div>
                <div className="mb-6">
                  <input
                    type="search"
                    value={filterQuery}
                    onChange={e => setFilterQuery(e.target.value)}
                    placeholder={words('shortcutOverlay.filterShortcutsActionKey')}
                    aria-label={words('shortcutOverlay.filterKeyboardShortcuts')}
                    className="input-field w-full px-4 py-2.5 min-h-11 rounded-xl border border-[var(--line)] bg-[var(--ink)]/40 text-sm text-[var(--text)]"
                  />
                </div>
                <h3 className="text-xs font-bold text-[var(--text)] uppercase tracking-wider mb-6 flex items-center gap-2">
                  <Command size={14} className="text-[var(--muted)]" />
                  {words('shortcutOverlay.systemShortcuts')}
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {shortcuts.map((s) => (
                    <div 
                      key={s.key}
                      className="flex items-center justify-between p-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] shadow-sm hover:border-[var(--line)] transition-all group"
                    >
                      <div className="flex items-center gap-4">
                        <div className="w-8 h-8 rounded-lg bg-[var(--ink)] border border-[var(--line)] flex items-center justify-center text-[var(--muted)] group-hover:text-[var(--brass-text)] transition-colors">
                          <s.icon aria-hidden="true" size={16} />
                        </div>
                        <span className="text-sm font-semibold text-[var(--text)]">{s.desc}</span>
                      </div>
                      
                      <div className="flex items-center gap-2">
                        <kbd dir="ltr" className="px-3 py-1.5 min-h-[30px] min-w-[32px] rounded-lg bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] text-xs font-mono font-bold uppercase tracking-wider flex items-center justify-center shadow-inner">
                          {s.key}
                        </kbd>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <ScreenShortcutHelp mac={mac} />

              {hasSpeedDials && (
                <div>
                  <h3 className="text-xs font-bold text-[var(--text)] uppercase tracking-wider mb-6 flex items-center gap-2">
                    <Zap size={14} className="text-[var(--brass-text)]" />
                    {words('shortcutOverlay.configuredSpeedDials')}
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {Object.entries(speedDials).map(([key, tabId]) => {
                      const tab = ALL_TOOLS.find(t => t.id === tabId);
                      return (
                        <div 
                          key={key}
                          className="flex items-center justify-between p-4 rounded-2xl border border-[var(--brass-line)] bg-[var(--brass-soft)] shadow-sm transition-all"
                        >
                          <div className="flex items-center gap-4">
                            <div className="w-8 h-8 rounded-lg bg-[var(--brass-soft)] border border-[var(--brass-line)] flex items-center justify-center text-[var(--brass-text)] font-black">
                              {(((((tab as typeof tab & { name?: string })?.label as Record<string, string> | undefined)?.[language]) || (tab as typeof tab & { name?: string })?.label?.['en']) || (tab as typeof tab & { name?: string })?.name || tabId).charAt(0)}
                            </div>
                            <span className="text-sm font-semibold text-[var(--text)]">
                              {tab ? (((((tab as typeof tab & { name?: string }).label as Record<string, string> | undefined)?.[language]) || (tab as typeof tab & { name?: string }).label?.['en']) || (tab as typeof tab & { name?: string }).name || tab.id) : tabId}
                            </span>
                          </div>
                          
                          <div className="flex items-center gap-2">
                            <kbd dir="ltr" className="px-3 py-1.5 min-h-[30px] min-w-[32px] rounded-lg bg-[var(--surface)] border border-[var(--brass-line)] text-[var(--brass-text)] text-xs font-mono font-bold uppercase tracking-wider flex items-center justify-center shadow-sm">
                              {shortcutLabel(`alt+${key}`, mac)}
                            </kbd>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
            
            <div className="p-4 md:p-6 bg-[var(--surface)] text-center shrink-0">
              <p className="text-xs font-black text-[var(--text)]/40 uppercase tracking-[0.3em]">
                {words('shortcutOverlay.masterProtocolVelocityEfficiency')}
              </p>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

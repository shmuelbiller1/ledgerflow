import React, { useState } from 'react';
import { useUIStore } from '../../../stores/useUIStore';
import { APP_TABS, SETTINGS_TABS_REGISTRY, REPORT_TABS_REGISTRY, INTELLIGENCE_TABS_REGISTRY, ANALYTICAL_LENSES_REGISTRY } from '../../../config/registry';
import { Plus, Trash2, Keyboard } from 'lucide-react';
import { Labelled } from '../../ui/Labelled';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';

export default function ShortcutSettings() {
  const words = useArea(settingsWords);
  const language = useUIStore(state => state.language);
  const speedDials = useUIStore(state => state.speedDials);
  const setSpeedDial = useUIStore(state => state.setSpeedDial);
  const removeSpeedDial = useUIStore(state => state.removeSpeedDial);

  const [newKey, setNewKey] = useState('');
  const [selectedTab, setSelectedTab] = useState('');

  
  const ALL_TOOLS = Array.from(
    new Map(
      [
        ...APP_TABS,
        ...SETTINGS_TABS_REGISTRY,
        ...REPORT_TABS_REGISTRY,
        ...INTELLIGENCE_TABS_REGISTRY,
        ...ANALYTICAL_LENSES_REGISTRY,
      ].map((tool) => [tool.id, tool]),
    ).values(),
  );
  
  const handleAdd = () => {
    if (newKey && selectedTab) {
      setSpeedDial(newKey.toLowerCase(), selectedTab);
      setNewKey('');
      setSelectedTab('');
    }
  };

  return (
    <div className="space-y-8 animate-fade-in">
      <div>
        <h2 className="text-2xl font-black text-[var(--text)] tracking-tight flex items-center gap-3">
          <Keyboard aria-hidden="true" size={24} className="text-[var(--muted)]" />
          {words('shortcutSettings.speedDialShortcuts')}
        </h2>
        <p className="text-[var(--muted)] mt-2">
          {fillNodes(words('shortcutSettings.assignQuicklyNavigateAnyTool'), { altKey: <code>{words('shortcutSettings.altKey')}</code> })}
        </p>
      </div>

      <div className="bg-[var(--ink)] border border-[var(--line)] rounded-2xl p-6">
        <h3 className="text-sm font-bold text-[var(--text)] uppercase tracking-wider mb-4">{words('shortcutSettings.addNewSpeedDial')}</h3>
        <div className="flex flex-col sm:flex-row gap-4 items-end">
          <div className="flex-1 space-y-2">
            <Labelled labelClassName="text-xs font-semibold text-[var(--muted)] uppercase tracking-wider" label={words('shortcutSettings.keyEG12')}>
              <input 
                type="text" 
                maxLength={1}
                value={newKey}
                onChange={(e) => setNewKey(e.target.value)}
                className="input-field w-full px-4 py-2 border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none bg-[var(--surface)]"
                placeholder={words('shortcutSettings.key')}
              />
            </Labelled>
          </div>
          <div className="flex-1 space-y-2">
            <Labelled labelClassName="text-xs font-semibold text-[var(--muted)] uppercase tracking-wider" label={words('shortcutSettings.targetTool')}>
              <select 
                value={selectedTab}
                onChange={(e) => setSelectedTab(e.target.value)}
                className="input-field w-full px-4 py-2 border border-[var(--line)] rounded-xl focus:ring-2 focus:ring-[var(--line)] outline-none bg-[var(--surface)]"
              >
                <option value="">{words('shortcutSettings.selectTool')}</option>
                {ALL_TOOLS.map(tab => (
                  <option key={tab.id} value={tab.id}>
                    {((((tab as typeof tab & { name?: string }).label as Record<string, string> | undefined)?.[language]) || (tab as typeof tab & { name?: string }).label?.['en']) || (tab as typeof tab & { name?: string }).name || tab.id}
                  </option>
                ))}
              </select>
            </Labelled>
          </div>
          <button 
            onClick={handleAdd}
            disabled={!newKey || !selectedTab}
            className="h-10 px-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl font-medium hover:brightness-95 disabled:opacity-50 flex items-center gap-2 cursor-pointer"
           aria-label={words('scheduledReportsSettings.add')}>
            <Plus aria-hidden="true" size={16} />
            {words('scheduledReportsSettings.add')}
          </button>
        </div>
      </div>

      <div className="space-y-4">
        <h3 className="text-sm font-bold text-[var(--text)] uppercase tracking-wider">{words('shortcutSettings.activeSpeedDials')}</h3>
        {!speedDials || Object.entries(speedDials).length === 0 ? (
          <div className="p-8 border border-dashed border-[var(--line)] rounded-2xl text-center text-[var(--muted)]">
            {words('shortcutSettings.noSpeedDialsConfigured')}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {Object.entries(speedDials).map(([key, tabId]) => {
              const tab = ALL_TOOLS.find(t => t.id === tabId);
              return (
                <div key={key} className="flex items-center justify-between p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl shadow-sm">
                  <div className="flex items-center gap-4">
                    <div className="w-10 h-10 bg-[var(--surface)] text-[var(--text)] rounded-xl flex items-center justify-center font-mono font-bold">
                      ⌥ {key.toUpperCase()}
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-[var(--text)]">
                        {tab ? (((((tab as typeof tab & { name?: string }).label as Record<string, string> | undefined)?.[language]) || (tab as typeof tab & { name?: string }).label?.['en']) || (tab as typeof tab & { name?: string }).name || tab.id) : tabId}
                      </div>
                      <div className="text-xs text-[var(--muted)]">{words('shortcutSettings.alt', { key: key.toUpperCase() })}</div>
                    </div>
                  </div>
                  <button aria-label={words('shortcutSettings.removeSpeedDialShortcut')}
                    onClick={() => removeSpeedDial(key)}
                    className="p-2 text-[var(--muted)] hover:text-[var(--neg)] hover:bg-[var(--neg)]/10 rounded-lg transition-colors cursor-pointer"
                  >
                    <Trash2 aria-hidden="true" size={16} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

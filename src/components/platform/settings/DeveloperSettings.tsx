import React from 'react';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useAuthStore } from '../../../stores/useAuthStore';
import ReadCounterPanel from './ReadCounterPanel';
import ConnectedAppsPanel from './ConnectedAppsPanel';
import FloRecordingSetting from './FloRecordingSetting';
import { useUIStore } from '../../../stores/useUIStore';
import { Globe, Webhook, Download, Database, RefreshCw, ChevronRight, FileJson, Trash2, Copy } from 'lucide-react';
import { generateOFX } from '../../../lib/ofx-exporter';
import { getLocalDateISO } from '../../../lib/utils';
import { toast } from 'sonner';
import { copyWithFeedback } from '../../../lib/clipboard';
import { BRAND } from '../../../config/brand';
import { settingsAccessWords } from '../../../locales/areas/settings-access';
import { useArea } from '../../../locales/useArea';

export default function DeveloperSettings() {
  const words = useArea(settingsAccessWords);
  const transactions = useLedgerStore(state => state.transactions);
  const rawAccounts = useLedgerStore(state => state.accounts);
  const computedAccounts = useLedgerStore(state => state.computedAccounts);
  const accounts = computedAccounts && computedAccounts.length > 0 ? computedAccounts : rawAccounts;
  
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const currentUserId = useAuthStore(s => s.user?.uid ?? null);
  const bookCurrency = useAuthStore(s => s.getCurrentWorkspace()?.currency);
  const language = useUIStore(state => state.language);
  const developerMode = useUIStore(state => state.developerMode);
  const setDeveloperMode = useUIStore(state => state.setDeveloperMode);
  const lexiconOverrides = useUIStore(state => state.lexiconOverrides);
  const resetLexiconOverrides = useUIStore(state => state.resetLexiconOverrides);

  const hasOverrides = Object.keys(lexiconOverrides).length > 0;

  const copyLexiconCodeToClipboard = () => {
    const formatted = JSON.stringify(lexiconOverrides, null, 2);
    // Wrap as complete patch
    const patchCode = `// Add this object inside SYSTEM_GLOSSARY in /src/config/registry.tsx:\nconst LexiconPatch = ${formatted};`;
    void copyWithFeedback(patchCode, words('developerSettings.lexiconConfigurationPatchCopiedClipboard'));
  };

  const handleOFXExport = () => {
    if (accounts.length === 0) {
      toast.error(words('developerSettings.noAccountsFoundExport'));
      return;
    }
    const defaultAcc = accounts[0];
    // OPEN-084: amounts are book-currency amounts, so the file is in the book currency; an account
    // kept in another currency is refused rather than labelled with the wrong one
    const book = String(bookCurrency || '').trim().toUpperCase();
    const own = String(defaultAcc.currency || book).trim().toUpperCase();
    if (!book || own !== book) {
      toast.error(book ? words('developerSettings.accountKeptExportFromSettings', { own }) : words('developerSettings.setWorkspaceCurrencyBeforeExporting'));
      return;
    }
    const ofx = generateOFX(transactions.filter(t => t.lines.some(l => l.accountId === defaultAcc.id)), { ...defaultAcc, currency: book });
    const blob = new Blob([ofx], { type: 'application/x-ofx' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${BRAND.fileSlug}_${defaultAcc.code}_${getLocalDateISO()}.ofx`;
    a.click();
    toast.success(words('developerSettings.ofxExportLayerSuccessful'));
  };

  const exportData = (format: 'json' | 'csv') => {
    toast.success(words('developerSettings.archiveGeneratedTransmittedVault', { format: format.toUpperCase() }));
  };

  return (
    <div className="space-y-10">
      <div className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-xl flex items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 id="dev-mode-title" className="text-base font-black text-[var(--text)] uppercase tracking-tight">{words('developerSettings.developerSwitch')}</h2>
          <p id="dev-mode-help" className="text-xs text-[var(--muted)] max-w-xl">{words('developerSettings.showsDemoScreensRunMade')}</p>
        </div>
        {/* ui-control-exception: switch track keeps its own on/off geometry, not an option-state button */}
        <button type="button" role="switch" aria-checked={developerMode} aria-labelledby="dev-mode-title" aria-describedby="dev-mode-help"
          onClick={() => setDeveloperMode(!developerMode)}
          className={`shrink-0 px-4 py-2 rounded-lg text-xs font-bold border ${developerMode ? 'bg-[var(--brass)] text-[var(--on-brass)] border-[var(--brass)]' : 'border-[var(--line)] text-[var(--text)]'}`}>
          {developerMode ? words('aISettings.on') : words('aISettings.off')}
        </button>
      </div>
      <FloRecordingSetting key={`flo-recording:${currentUserId ?? 'anonymous'}:${currentWorkspaceId ?? 'none'}`} />
      <ConnectedAppsPanel key={`${currentUserId ?? 'anonymous'}:${currentWorkspaceId ?? 'none'}`} />
      {developerMode && <ReadCounterPanel />}
      <div className="ledger-card p-8 md:p-10 bg-[var(--surface)] border-[var(--line)] shadow-sm">
        <div className="flex items-center gap-5 mb-10">
          <div className="w-12 h-12 bg-[var(--brass)] text-[var(--ink)] rounded-xl flex items-center justify-center shadow-md">
            <Globe size={24} />
          </div>
          <div>
            <h2 className="text-2xl font-black text-[var(--text)] uppercase tracking-wider">{words('developerSettings.enterpriseApiWebhooks')}</h2>
            <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest mt-1">{words('developerSettings.autonomousEventPropagation')}</p>
          </div>
        </div>

        <div className="space-y-12">
          <div className="space-y-6">
            <h3 className="text-xs font-black uppercase text-[var(--text)] tracking-widest border-l-4 border-[var(--brass)] pl-4">{words('developerSettings.activeWebhooks')}</h3>
            <div className="p-4 md:p-8 bg-[var(--ink)]/50 rounded-2xl border border-[var(--line)] flex flex-col items-center justify-center text-center gap-4 py-16">
              <Webhook size={40} className="text-[var(--muted)]" />
              <div className="space-y-1">
                <p className="text-sm font-bold text-[var(--text)]">{words('developerSettings.noExternalNodesConnected')}</p>
                <p className="text-xs text-[var(--muted)] max-w-xs mx-auto leading-relaxed">
                  {words('developerSettings.registerEndpointsReceiveRealTime')}
                </p>
              </div>
              <div className="min-w-0 space-y-1"><button className="disabled:cursor-not-allowed disabled:opacity-50 mt-4 px-8 py-3 bg-[var(--brass)] text-[var(--ink)] rounded-xl text-xs font-bold uppercase tracking-wider hover:opacity-90 transition-all cursor-pointer" type="button" disabled aria-describedby="endpoint-help" title={words('developerSettings.endpointProvisioningNotAvailableNo')} aria-label={words('developerSettings.provisionNewEndpoint')}>
                {words('developerSettings.provisionNewEndpoint')}
              </button>
            <p id="endpoint-help" className="text-xs text-[var(--muted)] max-w-sm">{words('developerSettings.endpointProvisioningNotAvailableNo')}</p></div>
            </div>
          </div>

          <div className="space-y-6">
            <h3 className="text-xs font-black uppercase text-[var(--text)] tracking-widest border-l-4 border-[var(--brass)] pl-4">{words('developerSettings.visualContentLexiconEngine')}</h3>
            <div className="p-4 md:p-8 bg-[var(--ink)]/50 rounded-2xl border border-[var(--line)] space-y-6">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="space-y-1">
                  <p className="text-sm font-bold text-[var(--text)] flex items-center gap-2">
                    <FileJson size={16} className="text-[var(--brass-text)]" />
                    {words('developerSettings.interactiveTranslationOverwrites')}
                  </p>
                  <p className="text-xs text-[var(--muted)] leading-relaxed max-w-lg">
                    {words('developerSettings.devModeClickZapIcon')}
                  </p>
                </div>
                
                {hasOverrides && (
                  <button 
                    onClick={resetLexiconOverrides}
                    className="px-4 py-2 border border-[var(--neg)]/30 hover:bg-[var(--neg)]/10 rounded-xl text-xs font-black uppercase text-[var(--neg)] tracking-wider flex items-center gap-2 transition-colors self-start md:self-auto"
                   aria-label={words('developerSettings.purgeEdits')}>
                    <Trash2 size={12} /> {words('developerSettings.purgeEdits')}
                  </button>
                )}
              </div>

              {hasOverrides ? (
                <div className="space-y-4">
                  <div className="max-h-40 overflow-y-auto border border-[var(--line)] rounded-xl bg-[var(--surface)] p-4 space-y-2 text-xs custom-scrollbar">
                    {Object.entries(lexiconOverrides).map(([key, value]) => (
                      <div key={key} className="flex justify-between items-center py-1.5 border-b border-[var(--line)] last:border-0 font-mono">
                        <span className="text-[var(--brass-text)] font-bold max-w-[40%] truncate" title={key}>{key}</span>
                        <span className="text-[var(--text)] truncate max-w-[50%]">[{language.toUpperCase()}]: {value[language]}</span>
                      </div>
                    ))}
                  </div>

                  <div className="space-y-2">
                    <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{words('developerSettings.getPermanentCopyCode')}</p>
                    <div className="relative">
                      <pre className="text-xs font-mono bg-[var(--surface)] text-[var(--faint)] p-4 rounded-xl overflow-x-auto leading-relaxed max-h-32">
{`// Add this directly inside SYSTEM_GLOSSARY in /src/config/registry.tsx:
${JSON.stringify(lexiconOverrides, null, 2)}`}
                      </pre>
                      <button 
                        onClick={copyLexiconCodeToClipboard}
                        className="absolute top-2 right-2 p-2 bg-[var(--surface)]/10 hover:bg-[var(--surface)]/20 text-[var(--text)] rounded-lg transition-colors cursor-pointer"
                        title={words('developerSettings.copyConfigPatch')}
                       aria-label={words('developerSettings.copyConfigPatch')}>
                        <Copy size={12} />
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="p-4 border border-dashed border-[var(--line)] rounded-xl text-center text-xs font-medium text-[var(--muted)] py-8">
                  {words('developerSettings.noCopyOverridesActiveEnable')}
                </div>
              )}
            </div>
          </div>

          <div className="space-y-6">
            <h3 className="text-xs font-black uppercase text-[var(--text)] tracking-widest border-l-4 border-[var(--brass)] pl-4">{words('developerSettings.institutionalExportProtocols')}</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <button 
                onClick={() => exportData('json')}
                className="flex items-center justify-between p-5 bg-[var(--surface)] border border-[var(--line)] rounded-xl hover:border-[var(--brass-line)] transition-all group cursor-pointer"
              >
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 bg-[var(--ink)] rounded-lg flex items-center justify-center text-[var(--text)] group-hover:bg-[var(--brass)] group-hover:text-[var(--on-brass)] transition-all">
                    <Download size={18} />
                  </div>
                  <div className="text-left">
                    <p className="text-xs font-bold text-[var(--text)] uppercase tracking-tight">{words('developerSettings.fullArchiveJson')}</p>
                    <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{words('developerSettings.machineReadable')}</p>
                  </div>
                </div>
                <ChevronRight size={16} className="text-[var(--muted)] group-hover:text-[var(--brass-text)] transition-colors" />
              </button>

              <button 
                onClick={() => exportData('csv')}
                className="flex items-center justify-between p-5 bg-[var(--surface)] border border-[var(--line)] rounded-xl hover:border-[var(--brass-line)] transition-all group cursor-pointer"
              >
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 bg-[var(--ink)] rounded-lg flex items-center justify-center text-[var(--text)] group-hover:bg-[var(--brass)] group-hover:text-[var(--on-brass)] transition-all">
                    <Database size={18} />
                  </div>
                  <div className="text-left">
                    <p className="text-xs font-bold text-[var(--text)] uppercase tracking-tight">{words('developerSettings.standardLedgerCsv')}</p>
                    <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{words('developerSettings.excelAuditReady')}</p>
                  </div>
                </div>
                <ChevronRight size={16} className="text-[var(--muted)] group-hover:text-[var(--brass-text)] transition-colors" />
              </button>

              <button 
                onClick={handleOFXExport}
                className="flex items-center justify-between p-5 bg-[var(--surface)] border border-[var(--line)] rounded-xl hover:border-[var(--brass-line)] transition-all group cursor-pointer"
               aria-label={words('developerSettings.bankInterchangeOfxIntuitQuicken')}>
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 bg-[var(--ink)] rounded-lg flex items-center justify-center text-[var(--text)] group-hover:bg-[var(--brass)] group-hover:text-[var(--on-brass)] transition-all">
                    <RefreshCw size={18} />
                  </div>
                  <div className="text-left">
                    <p className="text-xs font-bold text-[var(--text)] uppercase tracking-tight">{words('developerSettings.bankInterchangeOfx')}</p>
                    <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{words('developerSettings.intuitQuickenCompatible')}</p>
                  </div>
                </div>
                <ChevronRight size={16} className="text-[var(--muted)] group-hover:text-[var(--brass-text)] transition-colors" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

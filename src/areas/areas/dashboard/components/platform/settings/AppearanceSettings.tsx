import { toast } from 'sonner';
import React, { useState, useId } from 'react';
import { 
  Type, 
  Sliders, 
  Sun, 
  Moon, 
  Monitor, 
  Palette, 
  Check, 
  Grid, 
  Calendar,
  Clock,
  Globe
} from 'lucide-react';
import { cn, DATE_DISPLAY_FORMATS, formatDate } from '../../../lib/utils';
import { TAX_ROUNDING, type TaxRounding } from '../../../areas/tax/domain/taxCodes';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useUIStore } from '../../../stores/useUIStore';
import { useAuthStore } from '../../../stores/useAuthStore';
import MoneyDisplayPanel from './MoneyDisplayPanel';
import PersonalCurrencyPanel from './PersonalCurrencyPanel';
import InstallAppPanel from './InstallAppPanel';
import { PaymentTermsSettings } from './PaymentTermsSettings';
import { PaymentTypesSettings } from './PaymentTypesSettings';
import { CustomerGroupsSettings } from './CustomerGroupsSettings';
import { saveWorkspaceSettings } from '../../../lib/workspaceSettingsSave';
import ResetLayoutPanel from './ResetLayoutPanel';
import { settingsWords } from '../../../locales/areas/settings';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { formatMoney } from '../../../lib/moneyFormat';
import { TruthEngine } from '../../../modules/integrity/TruthEngine';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';
import MostUsedSetting from './MostUsedSetting';

export default function AppearanceSettings() {
  const t = useArea(settingsWords);
  const bookCurrency = useBookCurrency();
  const sample = (amount: number) => formatMoney(TruthEngine.parseAmountToCents(amount, bookCurrency), bookCurrency);
  const settingsId = useId();
  const theme = useUIStore(state => state.theme);
  const setTheme = useUIStore(state => state.setTheme);
  const fontSizeScale = useUIStore(state => state.fontSizeScale);
  const fontSizePreset = useUIStore(state => state.fontSizePreset);
  const setFontSizeScale = useUIStore(state => state.setFontSizeScale);
  const setFontSizePreset = useUIStore(state => state.setFontSizePreset);
  const fontFamily = useUIStore(state => state.fontFamily);
  const setFontFamily = useUIStore(state => state.setFontFamily);
  const accentColor = useUIStore(state => state.accentColor);
  const setAccentColor = useUIStore(state => state.setAccentColor);
  const rowDensity = useUIStore(state => state.rowDensity);
  const setRowDensity = useUIStore(state => state.setRowDensity);
  const highContrast = useUIStore(state => state.highContrast);
  const setHighContrast = useUIStore(state => state.setHighContrast);
  const reduceMotion = useUIStore(state => state.reduceMotion);
  const setReduceMotion = useUIStore(state => state.setReduceMotion);
  const dateFormatPref = useUIStore(state => state.dateFormatPref);
  const setDateFormatPref = useUIStore(state => state.setDateFormatPref);
  useUIStore(state => state.numberDecimals);
  useUIStore(state => state.setNumberDecimals);

  const currentWorkspaceId = useAuthStore(state => state.currentWorkspaceId);
  const workspaces = useAuthStore(state => state.workspaces);
  const setWorkspaces = useAuthStore(state => state.setWorkspaces);

  const activeWorkspace = workspaces.find(w => w.id === currentWorkspaceId);
  const role = useCurrentRole();
  const canChangeWorkspace = role === 'owner' || role === 'accountant';
  const currentTimezone = activeWorkspace?.timezone || 'UTC';
  const [isUpdatingZone, setIsUpdatingZone] = useState(false);

  const handleTimezoneChange = async (newZone: string) => {
    if (!currentWorkspaceId || !canChangeWorkspace) return;
    setIsUpdatingZone(true);
    try {
      await saveWorkspaceSettings(currentWorkspaceId, { timezone: newZone });
      const updated = workspaces.map(w => {
        if (w.id === currentWorkspaceId) {
          return { ...w, timezone: newZone };
        }
        return w;
      });
      setWorkspaces(updated);
    } catch (err) {
      console.error("[Settings] Failed to save workspace timezone:", err);
      toast.error(t('appearanceSettings.timeZoneCouldNotBe'));
    } finally {
      setIsUpdatingZone(false);
    }
  };

  // Fiscal year start: reports' year and quarter pickers follow it
  const fiscalStartMonth = activeWorkspace?.fiscalYearStartMonth || 1;
  const handleFiscalStartChange = async (month: number) => {
    if (!currentWorkspaceId || !canChangeWorkspace) return;
    try {
      await saveWorkspaceSettings(currentWorkspaceId, { fiscalYearStartMonth: month, fiscalYearStartDay: 1 });
      setWorkspaces(workspaces.map(w => (w.id === currentWorkspaceId ? { ...w, fiscalYearStartMonth: month, fiscalYearStartDay: 1 } : w)));
      toast.success(t('appearanceSettings.fiscalYearStartSaved'));
    } catch (err) {
      console.error("[Settings] Failed to save fiscal year start:", err);
      toast.error(t('appearanceSettings.fiscalYearStartCouldNot'));
    }
  };

  // Y-35: how tax on new and edited invoices and bills is rounded to cents
  const taxRounding: TaxRounding = activeWorkspace?.taxRounding || 'half_up';
  // not async: the select's change has no caller waiting, so the outcome is reported here and only here
  // one save at a time: the select is disabled while a save runs, so an older write cannot land last
  const [isSavingTaxRounding, setIsSavingTaxRounding] = useState(false);
  // owners and accountants may change it (the database refuses others); others see it read-only
  const canSetTaxRounding = canChangeWorkspace;
  const handleTaxRoundingChange = (mode: TaxRounding): void => {
    const workspaceId = currentWorkspaceId;
    if (!workspaceId || isSavingTaxRounding || !canSetTaxRounding) return;
    setIsSavingTaxRounding(true);
    const startedBy = useAuthStore.getState().user?.uid;
    saveWorkspaceSettings(workspaceId, { taxRounding: mode }).then(() => {
      // a reply that arrives after a sign-out or account switch must not write the old account's workspaces back
      const now = useAuthStore.getState();
      if (now.user?.uid !== startedBy) return;
      now.setWorkspaces(now.workspaces.map(w => (w.id === workspaceId ? { ...w, taxRounding: mode } : w)));
      toast.success(t('appearanceSettings.taxRoundingSaved'));
    }, (err: unknown) => {
      console.error("[Settings] Failed to save tax rounding:", err);
      toast.error(t('appearanceSettings.taxRoundingCouldNotBe'));
    }).finally(() => setIsSavingTaxRounding(false));
  };

  const fontPresets = [
    { id: 'small', label: t('appearanceSettings.small'), scale: 90, desc: t('appearanceSettings.compactDataView90') },
    { id: 'normal', label: t('appearanceSettings.normal'), scale: 100, desc: t('appearanceSettings.standardTypography100') },
    { id: 'medium', label: t('appearanceSettings.medium'), scale: 110, desc: t('appearanceSettings.enhancedLegibility110') },
    { id: 'large', label: t('appearanceSettings.large'), scale: 120, desc: t('appearanceSettings.highVisibilityDisplay120') },
    { id: 'xlarge', label: t('appearanceSettings.extraLarge'), scale: 130, desc: t('appearanceSettings.maximumAccessibility130') }
  ];

  const fontFamilies = [
    { id: 'system', name: 'System Sans', style: 'font-sans', desc: t('appearanceSettings.nativeOsFontStack') },
    { id: 'inter', name: 'Inter UI', style: 'font-sans', desc: t('appearanceSettings.precisionGeometricSans') },
    { id: 'jakarta', name: 'Plus Jakarta', style: 'font-sans', desc: t('appearanceSettings.modernHighContrastDisplay') },
    { id: 'serif', name: 'Playfair Serif', style: 'font-serif', desc: t('appearanceSettings.classicalEditorialTypography') },
    { id: 'mono', name: 'JetBrains Mono', style: 'font-mono', desc: t('appearanceSettings.technicalFinancialLedgerCode') }
  ];

  const accentPalettes = [
    { id: 'emerald', name: t('appearanceSettings.emeraldBrass'), hex: '#D6A852' },
    { id: 'indigo', name: t('appearanceSettings.royalSapphire'), hex: '#6366F1' },
    { id: 'amber', name: t('appearanceSettings.amberGold'), hex: '#F59E0B' },
    { id: 'teal', name: t('appearanceSettings.oceanTeal'), hex: '#14B8A6' },
    { id: 'violet', name: t('appearanceSettings.crystalAmethyst'), hex: '#A855F7' },
    { id: 'rose', name: t('appearanceSettings.rubyRose'), hex: '#F43F5E' },
    { id: 'slate', name: t('appearanceSettings.steelSlate'), hex: '#94A3B8' }
  ];

  return (
    <div className="space-y-10">
      <ResetLayoutPanel />
      {/* Text Sizing & Font Scaling */}
      <div className="ledger-card p-8 md:p-10 bg-[var(--surface)] border border-[var(--line)] shadow-sm rounded-2xl space-y-8">
        <div className="flex items-center justify-between flex-wrap gap-4 border-b border-[var(--line)] pb-6">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-[var(--brass-soft)] border border-[var(--brass-line)] text-[var(--brass-text)] rounded-xl flex items-center justify-center">
              <Type aria-hidden="true" size={22} />
            </div>
            <div>
              <h2 className="text-xl font-bold text-[var(--text)]">{t('appearanceSettings.textSizingFontScale')}</h2>
              <p className="text-xs text-[var(--muted)]">{t('appearanceSettings.adjustTextSizeDynamicallyAcross')}</p>
            </div>
          </div>
          <div className="px-3.5 py-1.5 bg-[var(--panel)] border border-[var(--line)] rounded-xl font-mono text-xs font-bold text-[var(--brass-text)]">
            {t('appearanceSettings.currentScale', { fontSizeScale })}
          </div>
        </div>

        {/* Preset Selector */}
        <div role="group" aria-labelledby={`${settingsId}-size-presets`} className="space-y-3">
          <span id={`${settingsId}-size-presets`} className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{t('appearanceSettings.sizePresets')}</span>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {fontPresets.map((preset) => (
              <button
                key={preset.id}
                aria-pressed={fontSizePreset === preset.id}
                onClick={() => setFontSizePreset(preset.id as unknown as "small" | "normal" | "medium" | "large" | "xlarge")}
                className={cn(
                  "option-state btn-quiet p-3.5 rounded-xl border text-center transition-colors cursor-pointer flex flex-col items-center gap-1 whitespace-normal",
                  "bg-[var(--panel)] border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)] hover:border-[var(--brass-line)]"
                )}
              >
                <span className="font-semibold text-xs uppercase tracking-wider">{preset.label}</span>
                <span className="font-mono text-xs">{preset.scale}%</span>
              </button>
            ))}
          </div>
        </div>

        {/* Fine Slider */}
        <div className="space-y-3 p-5 bg-[var(--panel)] border border-[var(--line)] rounded-xl">
          <div className="flex items-center justify-between text-xs font-bold text-[var(--text)]">
            <label htmlFor={`${settingsId}-font-scale`} className="flex items-center gap-2">
              <Sliders aria-hidden="true" size={14} className="text-[var(--brass-text)]" />
              {t('appearanceSettings.fineGrainedFontScaleSlider')}
            </label>
            <span className="font-mono text-[var(--brass-text)]">{fontSizeScale}%</span>
          </div>
          <input
            id={`${settingsId}-font-scale`}
            type="range"
            min={80}
            max={150}
            step={5}
            value={fontSizeScale}
            onChange={(e) => setFontSizeScale(Number(e.target.value))}
            className="w-full accent-[var(--brass)] cursor-pointer h-2 bg-[var(--surface)] rounded-lg"
          />
          <div className="flex justify-between text-xs font-mono text-[var(--faint)]">
            <span>{t('appearanceSettings.80Compact')}</span>
            <span>{t('appearanceSettings.100Standard')}</span>
            <span>{t('appearanceSettings.120Large')}</span>
            <span>{t('appearanceSettings.150Max')}</span>
          </div>
        </div>

        {/* Live Typography Preview */}
        <div className="p-6 bg-[var(--ink)] border border-[var(--line)] rounded-xl space-y-3">
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-[var(--brass-text)]">
            {t('appearanceSettings.liveTypographyPreview')}
          </span>
          <div className="space-y-1">
            <h3 className="text-lg font-bold text-[var(--text)]">
              {t('appearanceSettings.generalLedgerAccountSummaryFy')}
            </h3>
            <p className="text-sm text-[var(--muted)] leading-relaxed">
              {t('appearanceSettings.operatingCashFlowGenerated142', { amount: sample(142500) })}
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs font-mono text-[var(--faint)] pt-2 border-t border-[var(--line)]/50">
            <span>{t('appearanceSettings.code1010Cash')}</span>
            <span>{t('appearanceSettings.debit1425000', { amount: sample(14250) })}</span>
            <span className="text-[var(--pos)]">{t('appearanceSettings.statusCleared')}</span>
          </div>
        </div>
      </div>

      {/* 3. Typography & Font Family */}
      <div className="ledger-card p-8 md:p-10 bg-[var(--surface)] border border-[var(--line)] shadow-sm rounded-2xl space-y-6">
        <div>
          <h2 className="text-xl font-bold text-[var(--text)]">{t('appearanceSettings.typographyFontFamily')}</h2>
          <p className="text-xs text-[var(--muted)] mt-1">{t('appearanceSettings.selectTypefaceFamilyUserInterface')}</p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
          {fontFamilies.map((font) => (
            <button
              key={font.id}
              aria-pressed={fontFamily === font.id}
              onClick={() => setFontFamily(font.id as unknown as "system" | "inter" | "jakarta" | "serif" | "mono")}
              className={cn(
                "option-state btn-quiet p-5 rounded-xl border text-start transition-colors cursor-pointer flex flex-col justify-between gap-3 group whitespace-normal",
                "bg-[var(--panel)] border-[var(--line)] hover:border-[var(--brass-line)]"
              )}
            >
              <div className="flex items-center justify-between">
                <span className="font-bold text-xs uppercase tracking-wider text-[var(--text)]">{font.name}</span>
                {fontFamily === font.id && <Check aria-hidden="true" size={16} className="text-[var(--brass-text)]" />}
              </div>
              <p className={cn("text-base text-[var(--text)] font-semibold truncate", font.style)}>
                {t('appearanceSettings.sample125000', { amount: sample(1250) })}
              </p>
              <span className="text-xs text-[var(--muted)]">{font.desc}</span>
            </button>
          ))}
        </div>
      </div>

      {/* 4. Color Palette & Theme Modes */}
      <div className="ledger-card p-8 md:p-10 bg-[var(--surface)] border border-[var(--line)] shadow-sm rounded-2xl space-y-8">
        <div>
          <h2 className="text-xl font-bold text-[var(--text)]">{t('appearanceSettings.themeModeColorAccent')}</h2>
          <p className="text-xs text-[var(--muted)] mt-1">{t('appearanceSettings.chooseYourBaseThemeMode')}</p>
        </div>

        {/* Theme Mode Buttons */}
        <div className="grid grid-cols-3 gap-4">
          {[
            { id: 'light', name: t('appearanceSettings.lightMode'), icon: Sun },
            { id: 'dark', name: t('appearanceSettings.darkMode'), icon: Moon },
            { id: 'system', name: t('appearanceSettings.systemAuto'), icon: Monitor }
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                aria-pressed={theme === item.id}
                onClick={() => setTheme(item.id as unknown as "light" | "dark" | "system")}
                className={cn(
                  "option-state btn-quiet p-4 rounded-xl border flex flex-col items-center gap-2 transition-colors cursor-pointer whitespace-normal",
                  "bg-[var(--panel)] border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
                )}
              >
                <Icon aria-hidden="true" size={20} className={theme === item.id ? "text-[var(--brass-text)]" : "text-[var(--muted)]"} />
                <span className="text-xs font-bold uppercase tracking-wider">{item.name}</span>
              </button>
            );
          })}
        </div>

        {/* Accent Color Palette Picker */}
        <div role="group" aria-labelledby={`${settingsId}-accent-palette`} className="space-y-3">
          <span id={`${settingsId}-accent-palette`} className="text-xs font-bold uppercase tracking-wider text-[var(--muted)] flex items-center gap-2">
            <Palette aria-hidden="true" size={14} className="text-[var(--brass-text)]" />
            {t('appearanceSettings.accentPalette')}
          </span>
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-3">
            {accentPalettes.map((palette) => (
              <button
                key={palette.id}
                aria-pressed={accentColor === palette.id}
                onClick={() => setAccentColor(palette.id as unknown as "emerald" | "indigo" | "amber" | "teal" | "violet" | "rose" | "slate")}
                className={cn(
                  "option-state btn-quiet p-3 rounded-xl border flex flex-col items-center gap-2 transition-colors cursor-pointer whitespace-normal",
                  "bg-[var(--panel)] border-[var(--line)] hover:border-[var(--brass-line)]"
                )}
              >
                <div className="w-6 h-6 rounded-full shadow-inner border border-white/20" style={{ backgroundColor: palette.hex }} />
                <span className="max-w-full text-center text-xs font-bold text-[var(--text)]">{palette.name}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 5. Layout Density & Formatting */}
      <div className="ledger-card p-8 md:p-10 bg-[var(--surface)] border border-[var(--line)] shadow-sm rounded-2xl space-y-8">
        <div>
          <h2 className="text-xl font-bold text-[var(--text)]">{t('appearanceSettings.layoutDensityRegionalPreferences')}</h2>
          <p className="text-xs text-[var(--muted)] mt-1">{t('appearanceSettings.configureRowSpacingDateFormats')}</p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Row Density */}
          <div role="group" aria-labelledby={`${settingsId}-row-density`} className="p-5 bg-[var(--panel)] border border-[var(--line)] rounded-xl space-y-3">
            <span id={`${settingsId}-row-density`} className="text-xs font-bold uppercase tracking-wider text-[var(--text)] flex items-center gap-2">
              <Grid aria-hidden="true" size={15} className="text-[var(--brass-text)]" />
              {t('appearanceSettings.tableRowDensity')}
            </span>
            <div className="flex flex-wrap gap-2">
              {[
                { id: 'compact', label: t('appearanceSettings.compact') },
                { id: 'normal', label: t('appearanceSettings.normal') },
                { id: 'comfortable', label: t('appearanceSettings.comfortable') }
              ].map((d) => (
                <button
                  key={d.id}
                  aria-pressed={rowDensity === d.id}
                  onClick={() => setRowDensity(d.id as unknown as "normal" | "compact" | "comfortable")}
                  className={cn(
                    "option-state btn-quiet min-h-11 flex-auto px-2 py-2 text-xs font-semibold uppercase tracking-wider rounded-lg border transition-colors cursor-pointer whitespace-normal",
                    "bg-[var(--surface)] border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
                  )}
                >
                  {d.label}
                </button>
              ))}
            </div>
          </div>

          <PersonalCurrencyPanel />

          <MoneyDisplayPanel />

          <InstallAppPanel />

          {/* Date Format */}
          <div role="group" aria-labelledby={`${settingsId}-date-format`} className="p-5 bg-[var(--panel)] border border-[var(--line)] rounded-xl space-y-3">
            <span id={`${settingsId}-date-format`} className="text-xs font-bold uppercase tracking-wider text-[var(--text)] flex items-center gap-2">
              <Calendar aria-hidden="true" size={15} className="text-[var(--brass-text)]" />
              {t('appearanceSettings.dateDisplayFormat')}
            </span>
            <div className="flex flex-wrap gap-2">
              {DATE_DISPLAY_FORMATS.map((fmt) => (
                <button
                  key={fmt}
                  aria-pressed={dateFormatPref === fmt}
                  onClick={() => setDateFormatPref(fmt)}
                  className={cn(
                    "option-state btn-quiet min-h-11 flex-auto px-2 py-2 text-xs font-mono font-semibold rounded-lg border transition-colors cursor-pointer whitespace-normal",
                    "bg-[var(--surface)] border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
                  )}
                >
                  {formatDate('2026-10-02', fmt)}
                </button>
              ))}
            </div>
          </div>

          {/* Workspace Timezone */}
          <div className="p-5 bg-[var(--panel)] border border-[var(--line)] rounded-xl space-y-3 md:col-span-2">
            <label htmlFor={`${settingsId}-timezone`} className="text-xs font-bold uppercase tracking-wider text-[var(--text)] flex items-center gap-2">
              <Clock aria-hidden="true" size={15} className="text-[var(--brass-text)]" />
              {t('appearanceSettings.workspaceTimezone')}
            </label>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <select
                id={`${settingsId}-timezone`}
                value={currentTimezone}
                onChange={(e) => handleTimezoneChange(e.target.value)}
                disabled={isUpdatingZone || !canChangeWorkspace}
                className="input-field flex-1 bg-[var(--surface)] text-[var(--text)] text-sm font-medium p-2.5 rounded-lg border border-[var(--line)] focus:outline-none focus:ring-1 focus:ring-[var(--focus)] cursor-pointer"
              >
                <option value="UTC">{t('appearanceSettings.utcCoordinatedUniversalTime')}</option>
                <option value="America/New_York">{t('appearanceSettings.americaNewYorkEasternTime')}</option>
                <option value="America/Chicago">{t('appearanceSettings.americaChicagoCentralTime')}</option>
                <option value="America/Denver">{t('appearanceSettings.americaDenverMountainTime')}</option>
                <option value="America/Los_Angeles">{t('appearanceSettings.americaLosAngelesPacificTime')}</option>
                <option value="Europe/London">{t('appearanceSettings.europeLondonGreenwichMeanTime')}</option>
                <option value="Europe/Paris">{t('appearanceSettings.europeParisCentralEuropeanTime')}</option>
                <option value="Asia/Jerusalem">{t('appearanceSettings.asiaJerusalemIsraelStandardTime')}</option>
                <option value="Asia/Tokyo">{t('appearanceSettings.asiaTokyoJapanStandardTime')}</option>
                <option value="Australia/Sydney">{t('appearanceSettings.australiaSydneyAustralianEasternTime')}</option>
              </select>
              <div className="flex items-center gap-2 text-xs text-[var(--muted)] px-3 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-lg">
                <Globe aria-hidden="true" size={14} className="text-[var(--brass-text)]" />
                <span>{fillNodes(t('appearanceSettings.active'), { currentTimezone: <strong>{currentTimezone}</strong> })}</span>
              </div>
            </div>
            <p className="text-xs text-[var(--muted)]">{t('appearanceSettings.lockGeneralLedgerTransactionEntry')}</p>
            {!canChangeWorkspace && <p className="text-xs text-[var(--muted)]">{t('appearanceSettings.ownersAccountantsChangeTimeZone')}</p>}
          </div>

          {/* Fiscal year start */}
          <div className="p-5 bg-[var(--panel)] border border-[var(--line)] rounded-xl space-y-3 md:col-span-2">
            <label htmlFor={`${settingsId}-fiscal-start`} className="text-xs font-bold uppercase tracking-wider text-[var(--text)] flex items-center gap-2">
              <Clock aria-hidden="true" size={15} className="text-[var(--brass-text)]" />
              {t('appearanceSettings.fiscalYearStarts')}
            </label>
            <select
              id={`${settingsId}-fiscal-start`}
              value={fiscalStartMonth}
              disabled={!canChangeWorkspace}
              onChange={(e) => handleFiscalStartChange(Number(e.target.value))}
              className="input-field w-full sm:w-64 bg-[var(--surface)] text-[var(--text)] text-sm font-medium p-2.5 rounded-lg border border-[var(--line)] focus:outline-none focus:ring-1 focus:ring-[var(--focus)] cursor-pointer"
            >
              {[t('appearanceSettings.january'), t('appearanceSettings.february'), t('appearanceSettings.march'), t('appearanceSettings.april'), t('appearanceSettings.may'), t('appearanceSettings.june'), t('appearanceSettings.july'), t('appearanceSettings.august'), t('appearanceSettings.september'), t('appearanceSettings.october'), t('appearanceSettings.november'), t('appearanceSettings.december')].map((m, i) => (
                <option key={m} value={i + 1}>{m}</option>
              ))}
            </select>
            <p className="text-xs text-[var(--muted)]">{t('appearanceSettings.reportsUseYearQuarterPickers')}</p>
            {!canChangeWorkspace && <p className="text-xs text-[var(--muted)]">{t('appearanceSettings.ownersAccountantsChangeFiscalYear')}</p>}
          </div>

          {/* Tax rounding (Y-35) */}
          <div className="p-5 bg-[var(--panel)] border border-[var(--line)] rounded-xl space-y-3 md:col-span-2">
            <label htmlFor={`${settingsId}-tax-rounding`} className="text-xs font-bold uppercase tracking-wider text-[var(--text)] flex items-center gap-2">
              {t('appearanceSettings.taxRounding')}
            </label>
            <select
              id={`${settingsId}-tax-rounding`}
              value={taxRounding}
              disabled={isSavingTaxRounding || !canSetTaxRounding}
              aria-busy={isSavingTaxRounding}
              onChange={(e) => handleTaxRoundingChange(e.target.value as TaxRounding)}
              className="input-field w-full sm:w-64 bg-[var(--surface)] text-[var(--text)] text-sm font-medium p-2.5 rounded-lg border border-[var(--line)] focus:outline-none focus:ring-1 focus:ring-[var(--focus)] cursor-pointer"
            >
              {(Object.keys(TAX_ROUNDING) as TaxRounding[]).map(mode => (
                <option key={mode} value={mode}>{TAX_ROUNDING[mode]}</option>
              ))}
            </select>
            <p className="text-xs text-[var(--muted)]">How the tax on an invoice or bill is rounded to the cent when it is created or edited. Documents already saved keep their tax.</p>
            {!canSetTaxRounding && <p className="text-xs text-[var(--muted)]">{t('appearanceSettings.ownersAccountantsChangeTaxRounding')}</p>}
          </div>

          {/* Payment terms (CC-08) */}
          <PaymentTermsSettings />

          {/* Payment types (CC-09) */}
          <PaymentTypesSettings />

          {/* Customer groups (CC-11) */}
          <CustomerGroupsSettings />

          {/* High Contrast Toggle */}
          <div className="p-5 bg-[var(--panel)] border border-[var(--line)] rounded-xl flex items-center justify-between">
            <div>
              <h3 className="text-xs font-bold text-[var(--text)] uppercase tracking-wider">{t('appearanceSettings.highContrastMode')}</h3>
              <p className="text-xs text-[var(--muted)] mt-0.5">{t('appearanceSettings.increasesTextContrastBorderLegibility')}</p>
            </div>
            {/* ui-control-exception: switch track keeps its own on/off geometry, not an option-state button */}
            <button
              type="button"
              role="switch"
              aria-checked={highContrast}
              aria-label={t('appearanceSettings.highContrast')}
              onClick={() => setHighContrast(!highContrast)}
              className={cn(
                "w-12 h-6 rounded-full transition-colors relative cursor-pointer p-0.5",
                highContrast ? "bg-[var(--brass)]" : "bg-[var(--surface)] border border-[var(--line)]"
              )}
            >
              <div className={cn(
                "w-5 h-5 rounded-full transition-transform",
                highContrast ? "bg-[var(--on-brass)] translate-x-6 rtl:-translate-x-6" : "bg-[var(--muted)] translate-x-0"
              )} />
            </button>
          </div>

          {/* Most used switch (moved here from the side menu) */}
          <MostUsedSetting />

          {/* Reduced Motion Toggle */}
          <div className="p-5 bg-[var(--panel)] border border-[var(--line)] rounded-xl flex items-center justify-between">
            <div>
              <h3 className="text-xs font-bold text-[var(--text)] uppercase tracking-wider">{t('appearanceSettings.reducedMotion')}</h3>
              <p className="text-xs text-[var(--muted)] mt-0.5">{t('appearanceSettings.minimizesPageTransitionsAnimations')}</p>
            </div>
            {/* ui-control-exception: switch track keeps its own on/off geometry, not an option-state button */}
            <button
              type="button"
              role="switch"
              aria-checked={reduceMotion}
              aria-label={t('appearanceSettings.reduceMotion')}
              onClick={() => setReduceMotion(!reduceMotion)}
              className={cn(
                "w-12 h-6 rounded-full transition-colors relative cursor-pointer p-0.5",
                reduceMotion ? "bg-[var(--brass)]" : "bg-[var(--surface)] border border-[var(--line)]"
              )}
            >
              <div className={cn(
                "w-5 h-5 rounded-full transition-transform",
                reduceMotion ? "bg-[var(--on-brass)] translate-x-6 rtl:-translate-x-6" : "bg-[var(--muted)] translate-x-0"
              )} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

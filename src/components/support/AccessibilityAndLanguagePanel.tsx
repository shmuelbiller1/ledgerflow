import React, { useEffect, useMemo, useState } from 'react';
import { Accessibility, CheckCircle2, Languages } from 'lucide-react';
import { auditScreenTranslations, type ScreenTranslationBundle } from '../../lib/i18n/screenTranslations';
import { BASE_SCREEN_TRANSLATION_TABLE, fetchScreenTextParts, withScreenTextParts, type ScreenTextPartRows } from '../../lib/i18n/baseScreenTranslations';
import { useUIStore } from '../../stores/useUIStore';
import { RowTable } from '../ui/RowTable';
import type { CompactScreenTextReport } from '../../lib/i18n/screenTextCoverage';
import ScreenTextCoverageSection from './ScreenTextCoverageSection';
import { supportWords } from '../../locales/areas/support';
import { useArea } from '../../locales/useArea';

interface AccessibilityAndLanguagePanelProps {
  onOpenSupport?: () => void;
  /**
   * Defaults to the registered catalogue: the 12 screens' own tables plus the per-screen modules the build lists in
   * `screen-text-parts.json`. A smaller catalogue can be supplied for inspection (then nothing is fetched).
   */
  bundles?: readonly ScreenTranslationBundle[];
  /** G-6: for tests; the app fetches the per-screen modules' rows the build wrote beside it. */
  loadParts?: () => Promise<ScreenTextPartRows[]>;
  /** G-22: for tests; the app fetches the list the build wrote beside it. */
  loadCoverage?: () => Promise<CompactScreenTextReport>;
}

export default function AccessibilityAndLanguagePanel({ onOpenSupport, bundles: givenBundles, loadParts = fetchScreenTextParts, loadCoverage }: AccessibilityAndLanguagePanelProps) {
  const t = useArea(supportWords);
  const [parts, setParts] = useState<ScreenTextPartRows[]>([]);
  useEffect(() => {
    if (givenBundles) return undefined;
    let live = true;
    // without the file (an old build, offline) the screens' own tables are still shown, just without the modules' rows
    loadParts().then(rows => { if (live) setParts(rows); }, () => undefined);
    return () => { live = false; };
  }, [givenBundles, loadParts]);
  const bundles = useMemo(() => givenBundles ?? withScreenTextParts(BASE_SCREEN_TRANSLATION_TABLE, parts), [givenBundles, parts]);
  const language = useUIStore(state => state.language);
  const setLanguage = useUIStore(state => state.setLanguage);
  const [selectedScreen, setSelectedScreen] = useState<string>(bundles[0]?.screenId ?? '');
  const [missingOnly, setMissingOnly] = useState(false);
  const auditRows = useMemo(() => auditScreenTranslations(bundles), [bundles]);
  const activeBundle = bundles.find(bundle => bundle.screenId === selectedScreen) ?? bundles[0];
  const visibleStrings = activeBundle?.strings.filter(item => !missingOnly || !item.en.trim() || !item.he.trim()) ?? [];

  return (
    <div dir={language === 'he' ? 'rtl' : 'ltr'} className="space-y-6">
      <section
        aria-labelledby="accessibility-statement-heading"
        className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-5 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 id="accessibility-statement-heading" className="text-base font-bold text-[var(--text)] flex items-center gap-2">
              <Accessibility className="w-4 h-4 text-[var(--brass-text)]" aria-hidden="true" />
              {language === 'he'
                ? 'הצהרת נגישות (יעד תאימות: WCAG 2.1 AA)'
                : 'Accessibility Statement (Target Standard: WCAG 2.1 AA)'}
            </h3>
            <p className="text-sm text-[var(--muted)] mt-1">
              {language === 'he'
                ? 'חלק מהמסכים נבדקו באופן אוטומטי ובעזרת מקלדת, בערכות נושא בהירה וכהה וברוחב טלפון. הבדיקות אינן מכסות את כל המסכים או כל המכשירים.'
                : 'Some screens have automated and keyboard checks in light and dark themes and at phone width. These checks do not cover every screen or device.'}
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-[var(--line)] overflow-hidden" role="group" aria-label={t('accessibilityAndLanguagePanel.accessibilityPanelLanguage')}>
            <button
              type="button"
              onClick={() => setLanguage('en')}
              aria-pressed={language === 'en'}
              className="option-state min-h-11 px-3 text-xs font-medium border border-transparent bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--elevated)]"
            >
              {t('accessibilityAndLanguagePanel.english')}
            </button>
            <button
              type="button"
              onClick={() => setLanguage('he')}
              aria-pressed={language === 'he'}
              className="option-state min-h-11 px-3 text-xs font-medium border border-transparent bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--elevated)]"
            >
              עברית
            </button>
          </div>
        </div>

        <ul className="space-y-2 text-sm text-[var(--text)]">
          <li>
            <strong>{language === 'he' ? 'ניגודיות וצבע:' : 'Contrast & colour independence:'}</strong>{' '}
            {language === 'he'
              ? 'אנו שואפים לניגודיות של לפחות 4.5:1 בטקסט ולסימון מפורש (+ / −) בנוסף לצבע. ייתכן שעדיין קיימים חריגים.'
              : 'We aim for at least 4.5:1 text contrast and explicit +/- signs alongside colour. Some exceptions may remain.'}
          </li>
          <li>
            <strong>{language === 'he' ? 'ניווט מקלדת וחלונות:' : 'Keyboard & dialogs:'}</strong>{' '}
            {language === 'he'
              ? 'חלונות נועדו ללכוד פוקוס, להיסגר ב-Escape ולהחזיר פוקוס לכפתור המפעיל; לא כל החלונות נבדקו. לחצו ? לרשימת הקיצורים.'
              : 'Modals are designed to trap focus, close with Escape and return focus to their trigger; not every modal has been tested. Press ? for shortcuts.'}
          </li>
          <li>
            <strong>{language === 'he' ? 'מגבלות ידועות וחלופות:' : 'Known limitations & alternatives:'}</strong>{' '}
            {language === 'he'
              ? 'בחלק מהגרפים זמינה תצוגת טבלה; לייבוא בנק זמינה העלאת CSV/OFX/QFX. אם נתקלתם במחסום, פנו לתמיכה.'
              : 'Some charts offer a table view; CSV/OFX/QFX upload is available for bank imports. Contact support if you encounter a barrier.'}
          </li>
        </ul>

        {onOpenSupport && (
          <button
            type="button"
            onClick={onOpenSupport}
            className="btn-tonal min-h-11 px-4 rounded-lg text-xs font-semibold"
          >
            {language === 'he' ? 'דיווח על בעיית נגישות בתמיכה' : 'Report an accessibility barrier'}
          </button>
        )}
      </section>

      <section
        aria-labelledby="screen-translations-heading"
        className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-5 space-y-4"
      >
        <div>
          <h3 id="screen-translations-heading" className="text-base font-bold text-[var(--text)] flex items-center gap-2">
            <Languages className="w-4 h-4 text-[var(--brass-text)]" aria-hidden="true" />
            {language === 'he'
              ? 'בדיקת כיסוי תרגום מסכים (אנגלית / עברית)'
              : 'Screen Translation Coverage & Terminology Reference (EN / HE)'}
          </h3>
          <p className="text-xs text-[var(--muted)] mt-1">
            {language === 'he'
              ? 'הבדיקה כוללת רק מחרוזות הרשומות בטבלת המסכים, ומזהה ערכים ריקים באנגלית או בעברית. היא אינה סורקת את כל הטקסט במסכים או בודקת את איכות התרגום.'
              : 'Checks only strings registered in the screen catalogue for blank English or Hebrew. It does not scan all screen text or assess translation quality.'}
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('accessibilityAndLanguagePanel.selectScreenTranslationBundle')}>
          {auditRows.map(row => (
            <button
              key={row.screenId}
              type="button"
              onClick={() => setSelectedScreen(row.screenId)}
              aria-pressed={selectedScreen === row.screenId}
              className="option-state min-h-11 px-3 rounded-lg text-xs font-medium border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--elevated)] inline-flex items-center gap-1.5"
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-[var(--pos)]" aria-hidden="true" />
              <bdi>{language === 'he' ? row.screenNameHe : row.screenNameEn}</bdi>
              <span className="opacity-80 tabular-nums">({row.translatedHeCount}/{row.totalKeys} {language === 'he' ? 'בעברית' : 'Hebrew'})</span>
            </button>
          ))}
        </div>

        <label className="inline-flex min-h-11 items-center gap-2 text-sm text-[var(--text)]">
          <input type="checkbox" checked={missingOnly} onChange={event => setMissingOnly(event.target.checked)} />
          {language === 'he' ? 'הצגת ערכים חסרים בלבד' : 'Show missing values only'}
        </label>
        {activeBundle && visibleStrings.length === 0 && (
          <p role="status" className="text-sm text-[var(--muted)]">
            {language === 'he' ? 'אין ערכים ריקים בטבלה הרשומה למסך זה.' : 'No blank values in this registered screen bundle.'}
          </p>
        )}
        {activeBundle && <div className="overflow-x-auto">
          <RowTable
            rowHeaderColumn={false}
            rowClassName="border-b border-[var(--line)]/60"
            caption={(<>{t('accessibilityAndLanguagePanel.englishHebrewUiStrings', { screenNameEn: activeBundle.screenNameEn })}</>)}
            rows={visibleStrings}
            rowKey={item => item.key}
            tableClassName="w-full text-sm"
            headRowClassName="border-b border-[var(--line)] text-xs text-[var(--muted)]"
            bodyClassName=""
            columns={[
              { header: t('accessibilityAndLanguagePanel.key'), className: "py-2 pr-3 font-mono text-xs text-[var(--muted)]", headClassName: "text-left py-2 pr-3", cell: (item) => item.key },
              { header: t('accessibilityAndLanguagePanel.englishEn'), className: "py-2 pr-3 text-[var(--text)]", headClassName: "text-left py-2 pr-3", cell: (item) => item.en.trim() ? item.en : (language === 'he' ? 'חסר' : 'Missing') },
              { header: t('accessibilityAndLanguagePanel.hebrewHe'), align: 'right', className: "py-2 pl-3 text-[var(--text)]", headClassName: "py-2 pl-3", cellProps: { dir: "rtl" }, cell: (item) => <bdi>{item.he.trim() ? item.he : (language === 'he' ? 'חסר' : 'Missing')}</bdi> },
            ]}
          />
        </div>}
      </section>

      <ScreenTextCoverageSection language={language === 'he' ? 'he' : 'en'} load={loadCoverage} />
    </div>
  );
}

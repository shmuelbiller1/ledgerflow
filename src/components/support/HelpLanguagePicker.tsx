import { supportCopyWords } from '../../locales/both/support-copy';
import type { UiLanguage } from '../../lib/i18n/uiLanguage';

/** Both help surfaces use screen-theme colours; --bg exists only in the print stylesheet. */
export default function HelpLanguagePicker({ language, onChange }: {
  language: UiLanguage;
  onChange: (next: UiLanguage) => void;
}) {
  return (
    <div role="group" aria-label={supportCopyWords.t('helpLanguagePicker.helpLanguage', undefined, language)}
      className="inline-flex overflow-hidden rounded border border-[var(--line)]">
      {(['en', 'he'] as const).map(code => (
        <button key={code} type="button" lang={code} aria-pressed={language === code} onClick={() => onChange(code)}
          className="option-state min-h-11 px-3 text-xs font-medium bg-[var(--surface)] text-[var(--text)]">
          {supportCopyWords.t('helpLanguagePicker.english', undefined, code)}
        </button>
      ))}
    </div>
  );
}

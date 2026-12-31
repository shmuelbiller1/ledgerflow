import { helpHeaderWords } from '../../locales/both/help-header';
import { MENU_LANGUAGES, languageEndonym } from '../../locales/config';
import type { UiLanguage } from '../../lib/i18n/uiLanguage';

/** Both help surfaces use screen-theme colours; --bg exists only in the print stylesheet. */
export default function HelpLanguagePicker({ language, onChange, ariaLabel, className = 'rounded' }: {
  language: UiLanguage;
  onChange: (next: UiLanguage) => void;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <div role="group" aria-label={ariaLabel ?? helpHeaderWords.t('helpLanguagePicker.helpLanguage', undefined, language)}
      className={`inline-flex overflow-hidden border border-[var(--line)] ${className}`}>
      {MENU_LANGUAGES.map(code => (
        <button key={code} type="button" lang={code} aria-pressed={language === code} onClick={() => onChange(code)}
          className="option-state btn-quiet min-h-11 rounded-none px-3 text-xs">
          {code === 'es' ? languageEndonym('es') : helpHeaderWords.t('helpLanguagePicker.english', undefined, code)}
        </button>
      ))}
    </div>
  );
}

/** EU-G1: the Reports text helper. `reportText(key, englishFallback)` answers in the person's language. */
import { useCallback } from 'react';
import { useUIStore } from '../../stores/useUIStore';
import { translateReportString } from '../../lib/i18n/reportTranslations';

export function useReportText() {
  const language = useUIStore(s => s.language);
  return useCallback((key: string, fallback: string) => translateReportString(key, language, fallback), [language]);
}

// one `fill` for both helpers
export { fill } from './reportTextShared';

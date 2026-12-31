/**
 * D-62: `reportText` for widgets shown outside the report screens (see reportTranslationsShared.ts). It reads
 * only the shared report strings, so those screens do not download every report's strings.
 */
import { useCallback } from 'react';
import { useUIStore } from '../../stores/useUIStore';
import { translateSharedReportString } from '../../lib/i18n/reportTranslationsShared';

export function useSharedReportText() {
  const language = useUIStore(s => s.language);
  return useCallback((key: string, fallback: string) => translateSharedReportString(key, language, fallback), [language]);
}

/** Puts values into a translated template: fill('Open {name}', { name }) — the value is inserted as is, `$` included. */
export function fill(text: string, values: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (whole, key: string) => (key in values ? String(values[key]) : whole));
}

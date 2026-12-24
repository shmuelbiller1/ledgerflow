import { readFileSync } from 'node:fs';
import path from 'node:path';

const text = (language: 'en' | 'he', area: string, id: string): string => {
  const row = (JSON.parse(readFileSync(path.resolve(`src/locales/${language}/${area}.json`), 'utf8')) as Record<string, string>)[id];
  if (!row) throw new Error(`No ${language} words for ${area} ${id}`);
  return row;
};
const literal = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/** The words one screen shows in one language, read from the app's own table. `{blanks}` are filled from `values`. */
export function words(language: 'en' | 'he', area: string, id: string, values: Record<string, string> = {}): string {
  return text(language, area, id).replace(/\{(\w+)\}/g, (blank, name: string) => values[name] ?? blank);
}

/**
 * Finds a control by its whole name in English or in Hebrew, for a test that changes the language while it runs.
 * A `{blank}` in the row matches any value.
 */
export function eitherLanguage(area: string, id: string): RegExp {
  const names = (['en', 'he'] as const).map(language => text(language, area, id).split(/\{\w+\}/).map(literal).join('.+'));
  return new RegExp(`^(?:${names.join('|')})$`);
}

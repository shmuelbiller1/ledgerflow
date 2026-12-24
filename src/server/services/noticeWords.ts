import he from '../../locales/he/notices.json' with { type: 'json' };
import { noticesWords } from '../../locales/areas/notices';
import { sentenceReader } from '../../locales/sentenceReader';
import { registerAreaText } from '../../locales/table';
import { APP_LANGUAGE_KEY } from '../../lib/layoutPreferences';

/**
 * The language a person reads, for an email to them. A notice is stored in English for everyone in the books, and each
 * screen shows it in its own language; an email has no screen, so the server puts it into the person's language itself.
 */
registerAreaText('he', noticesWords.name, he);
const read = sentenceReader([noticesWords.name]);

/** The language the person last chose in the app (it is part of the screen setup their profile keeps); English when they never did. */
export function personLanguage(person: Record<string, unknown> | undefined): 'en' | 'he' {
  const setup = (person?.layoutPreferences as { values?: Record<string, unknown> } | undefined)?.values;
  return setup?.[APP_LANGUAGE_KEY] === 'he' ? 'he' : 'en';
}

export function noticeIn(language: 'en' | 'he', notice: { title: string; message: string }): { title: string; message: string } {
  if (language === 'en') return { title: notice.title, message: notice.message };
  return { title: read(notice.title, language), message: read(notice.message, language) };
}

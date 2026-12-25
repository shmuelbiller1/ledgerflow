import he from '../../locales/he/notices.json' with { type: 'json' };
import { noticesWords } from '../../locales/areas/notices';
import { BASE_LANGUAGE, isLanguage, type Language } from '../../locales/config';
import { sentenceReader } from '../../locales/sentenceReader';
import { registerAreaText } from '../../locales/table';
import { SERVER_ANSWER_COLUMNS } from './serverAnswersData';
import { APP_LANGUAGE_KEY } from '../../lib/layoutPreferences';

/**
 * The language a person reads, for an email to them. A notice is stored in English for everyone in the books, and each
 * screen shows it in its own language; an email has no screen, so the server puts it into the person's language itself.
 */
registerAreaText('he', noticesWords.name, he);
registerAreaText('es', noticesWords.name, SERVER_ANSWER_COLUMNS.notices.es);
const read = sentenceReader([noticesWords.name]);

/** The language the person last chose in the app (it is part of the screen setup their profile keeps); English when they never did. */
export function personLanguage(person: Record<string, unknown> | undefined): Language {
  const setup = (person?.layoutPreferences as { values?: Record<string, unknown> } | undefined)?.values;
  const chosen = setup?.[APP_LANGUAGE_KEY];
  return isLanguage(chosen) ? chosen : BASE_LANGUAGE;
}

export function noticeIn(language: Language, notice: { title: string; message: string }): { title: string; message: string } {
  if (language === BASE_LANGUAGE) return { title: notice.title, message: notice.message };
  return { title: read(notice.title, language), message: read(notice.message, language) };
}

import { BASE_LANGUAGE, type Language } from '../../locales/config';
import { sentenceReader } from '../../locales/sentenceReader';
import { putAreaText } from '../../locales/table';
import { SERVER_ANSWER_COLUMNS } from './serverAnswersData';

const AREAS = Object.keys(SERVER_ANSWER_COLUMNS);
const read = sentenceReader(AREAS);
let registered = false;

function registerColumns(): void {
  if (registered) return;
  registered = true;
  for (const area of AREAS) {
    const column = SERVER_ANSWER_COLUMNS[area];
    putAreaText(BASE_LANGUAGE, area, column.en);
    putAreaText('es', area, column.es);
    if (column.he) putAreaText('he', area, column.he);
  }
}

/** The server's English sentence in Spanish, when a row holds it; otherwise the same text. */
export function serverAnswerIn(text: string, language: Language): string {
  if (language === BASE_LANGUAGE || !text.trim()) return text;
  registerColumns();
  return read(text, language);
}

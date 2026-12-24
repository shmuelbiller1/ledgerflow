import type { Language } from './config';
import { loadAreaText } from './load';
import { sentenceReader } from './sentenceReader';
import { chosenLanguage } from './table';
import { appShared } from './areas/app-shared';
import { booksShared } from './areas/books-shared';
import { importShared } from './areas/import-shared';
import { insightShared } from './areas/insight-shared';
import { noticesWords } from './areas/notices';
import { peopleShared } from './areas/people-shared';
import { recordShared } from './areas/record-shared';
import { serverAnswersWords } from './areas/server-answers';
import { startupWords } from './areas/startup';
import { stockShared } from './areas/stock-shared';
import { taxShared } from './areas/tax-shared';
import { tradeShared } from './areas/trade-shared';

/**
 * The rows an answer of the server can come from. The `*-shared` areas are here because the server answers with them
 * too: helpers it shares with the screens read their sentences from those rows, in English on the server.
 */
const AREAS = [serverAnswersWords, noticesWords, appShared, booksShared, recordShared, tradeShared, stockShared, importShared, taxShared, insightShared, peopleShared, startupWords].map(area => area.name);
const read = sentenceReader(AREAS);

/** Brings the rows of `language` into the page. */
export async function serverAnswerRows(language: Language): Promise<void> {
  await Promise.all(AREAS.map(area => loadAreaText(language, area)));
}

/** The answer in the chosen language, or the same text when no row holds it. */
export const readServerAnswer = (text: string): string => read(text, chosenLanguage());

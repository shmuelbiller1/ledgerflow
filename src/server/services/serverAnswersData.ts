import enAppShared from '../../locales/en/app-shared.json' with { type: 'json' };
import esAppShared from '../../locales/es/app-shared.json' with { type: 'json' };
import enBooksShared from '../../locales/en/books-shared.json' with { type: 'json' };
import esBooksShared from '../../locales/es/books-shared.json' with { type: 'json' };
import enImportShared from '../../locales/en/import-shared.json' with { type: 'json' };
import esImportShared from '../../locales/es/import-shared.json' with { type: 'json' };
import enInsightShared from '../../locales/en/insight-shared.json' with { type: 'json' };
import esInsightShared from '../../locales/es/insight-shared.json' with { type: 'json' };
import enNotices from '../../locales/en/notices.json' with { type: 'json' };
import esNotices from '../../locales/es/notices.json' with { type: 'json' };
import enPeopleShared from '../../locales/en/people-shared.json' with { type: 'json' };
import esPeopleShared from '../../locales/es/people-shared.json' with { type: 'json' };
import enRecordShared from '../../locales/en/record-shared.json' with { type: 'json' };
import esRecordShared from '../../locales/es/record-shared.json' with { type: 'json' };
import enServerAnswers from '../../locales/en/server-answers.json' with { type: 'json' };
import heServerAnswers from '../../locales/he/server-answers.json' with { type: 'json' };
import esServerAnswers from '../../locales/es/server-answers.json' with { type: 'json' };
import enStartup from '../../locales/en/startup.json' with { type: 'json' };
import esStartup from '../../locales/es/startup.json' with { type: 'json' };
import enStockShared from '../../locales/en/stock-shared.json' with { type: 'json' };
import esStockShared from '../../locales/es/stock-shared.json' with { type: 'json' };
import enTaxShared from '../../locales/en/tax-shared.json' with { type: 'json' };
import esTaxShared from '../../locales/es/tax-shared.json' with { type: 'json' };
import enTradeShared from '../../locales/en/trade-shared.json' with { type: 'json' };
import esTradeShared from '../../locales/es/trade-shared.json' with { type: 'json' };

export type ServerAnswerColumn = { en: Record<string, string>; es: Record<string, string>; he?: Record<string, string> };

/**
 * English and Spanish columns for the server-answer reader. The production server
 * build replaces this module with a compressed copy (scripts/build-server.mjs) so
 * the full table travels in the bundle without crossing the server size ceiling.
 * Source runs (tsx/tests) read the same files directly.
 */
export const SERVER_ANSWER_COLUMNS: Readonly<Record<string, ServerAnswerColumn>> = {
  'server-answers': { en: enServerAnswers, es: esServerAnswers, he: heServerAnswers },
  notices: { en: enNotices, es: esNotices },
  'app-shared': { en: enAppShared, es: esAppShared },
  'books-shared': { en: enBooksShared, es: esBooksShared },
  'record-shared': { en: enRecordShared, es: esRecordShared },
  'trade-shared': { en: enTradeShared, es: esTradeShared },
  'stock-shared': { en: enStockShared, es: esStockShared },
  'import-shared': { en: enImportShared, es: esImportShared },
  'tax-shared': { en: enTaxShared, es: esTaxShared },
  'insight-shared': { en: enInsightShared, es: esInsightShared },
  'people-shared': { en: enPeopleShared, es: esPeopleShared },
  startup: { en: enStartup, es: esStartup },
};

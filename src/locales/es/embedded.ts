import type { TextTable } from '../table';
import appShared from './app-shared.json' with { type: 'json' };
import booksShared from './books-shared.json' with { type: 'json' };
import importShared from './import-shared.json' with { type: 'json' };
import insightShared from './insight-shared.json' with { type: 'json' };
import notices from './notices.json' with { type: 'json' };
import peopleShared from './people-shared.json' with { type: 'json' };
import recordShared from './record-shared.json' with { type: 'json' };
import serverAnswers from './server-answers.json' with { type: 'json' };
import startup from './startup.json' with { type: 'json' };
import stockShared from './stock-shared.json' with { type: 'json' };
import taxShared from './tax-shared.json' with { type: 'json' };
import tradeShared from './trade-shared.json' with { type: 'json' };

/**
 * Spanish columns needed by the server-answer reader, embedded so a Node bundle
 * (which has no Vite `import.meta.glob`) still loads them. Browser builds use
 * their per-area lazy chunks first; this map is only the Node fallback.
 */
export const ES_EMBEDDED_COLUMNS: Readonly<Record<string, TextTable>> = {
  'server-answers': serverAnswers,
  notices,
  'app-shared': appShared,
  'books-shared': booksShared,
  'record-shared': recordShared,
  'trade-shared': tradeShared,
  'stock-shared': stockShared,
  'import-shared': importShared,
  'tax-shared': taxShared,
  'insight-shared': insightShared,
  'people-shared': peopleShared,
  startup,
};

import { screenTextPart } from '../screenTextPart';
import enScreenTransactionsJournalToolbar from '../../../locales/en/screen-transactions-journal-toolbar.json';
import heScreenTransactionsJournalToolbar from '../../../locales/he/screen-transactions-journal-toolbar.json';
import esScreenTransactionsJournalToolbar from '../../../locales/es/screen-transactions-journal-toolbar.json';
import { screenTransactionsJournalToolbar } from '../../../locales/areas/screen-transactions-journal-toolbar';
import { areaRows } from '../fromJson';

/** G-6: the Transactions screen (Journal Entries) toolbar. */
export const JOURNAL_TOOLBAR_TEXT = screenTextPart('transactions', areaRows(screenTransactionsJournalToolbar, enScreenTransactionsJournalToolbar, heScreenTransactionsJournalToolbar, esScreenTransactionsJournalToolbar));

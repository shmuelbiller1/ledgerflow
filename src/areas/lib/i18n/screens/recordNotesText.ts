import { screenTextPart } from '../screenTextPart';
import enScreenTransactionsRecordNotes from '../../../locales/en/screen-transactions-record-notes.json';
import heScreenTransactionsRecordNotes from '../../../locales/he/screen-transactions-record-notes.json';
import { screenTransactionsRecordNotes } from '../../../locales/areas/screen-transactions-record-notes';
import { areaRows } from '../fromJson';

/** G-6 round 2: the Notes and comment thread on every record page (shared). */
export const RECORD_NOTES_TEXT = screenTextPart('transactions', areaRows(screenTransactionsRecordNotes, enScreenTransactionsRecordNotes, heScreenTransactionsRecordNotes));

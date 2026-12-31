import { screenTextPart } from '../screenTextPart';
import enScreenTransactionsLinkedRecord from '../../../locales/en/screen-transactions-linked-record.json';
import heScreenTransactionsLinkedRecord from '../../../locales/he/screen-transactions-linked-record.json';
import { screenTransactionsLinkedRecord } from '../../../locales/areas/screen-transactions-linked-record';
import { areaRows } from '../fromJson';

/** G-6 round 2: the read-only linked record page opened from record links (shared). */
export const LINKED_RECORD_TEXT = screenTextPart('transactions', areaRows(screenTransactionsLinkedRecord, enScreenTransactionsLinkedRecord, heScreenTransactionsLinkedRecord));

import { screenTextPart } from '../screenTextPart';
import enScreenTransactionsAttachments from '../../../locales/en/screen-transactions-attachments.json';
import heScreenTransactionsAttachments from '../../../locales/he/screen-transactions-attachments.json';
import { screenTransactionsAttachments } from '../../../locales/areas/screen-transactions-attachments';
import { areaRows } from '../fromJson';

/** G-6 round 2: the Files panel on every record page (shared). */
export const ATTACHMENTS_TEXT = screenTextPart('transactions', areaRows(screenTransactionsAttachments, enScreenTransactionsAttachments, heScreenTransactionsAttachments));

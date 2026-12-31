import { certificateLetter } from '../../../../locales/both/certificate-letter';
import type { CertificateState } from '../customerTaxCertificates';
import type { Language } from '../../../../locales/config';

/**
 * C-83: the reminder letter for a customer's tax certificate — a draft, nothing sent.
 *
 * The report knows which certificates are expired or expire within 30 days. This builds the short
 * letter an accountant sends to ask for an updated one, in English or Hebrew, from the record as it
 * is saved. It makes no claim that the certificate is invalid or that the customer owes anything, and
 * it does not send, file or change any invoice: the reader copies it or opens it in their own mail app.
 */
export interface CertificateReminderRow {
  /** the customer's record id: two customers may share a name, and a letter belongs to a record */
  id?: string;
  customer: string;
  /** the certificate number as recorded (may be empty) */
  number: string;
  /** the expiry as recorded (may be empty) */
  expires: string;
  state: CertificateState;
  /** the customer's saved email, when there is one */
  email?: string;
}

export type ReminderLanguage = Language;

export interface CertificateReminderDraft {
  /** the customer's record id, carried through from the row (empty when the row had none) */
  id: string;
  customer: string;
  language: ReminderLanguage;
  subject: string;
  body: string;
  /** mailto: with the draft, when the customer has a saved email */
  mailto?: string;
}

/** A reminder is worth drafting only for a date that has passed, one coming up, or none at all. */
export function needsCertificateReminder(state: CertificateState): boolean {
  return state === 'Expired' || state === 'Expiring within 30 days' || state === 'No expiry recorded';
}

const recorded = (value: string, language: ReminderLanguage) => {
  const text = value.trim();
  if (text) return text;
  return certificateLetter.t('certificateReminder.notRecorded', undefined, language);
};

export function certificateReminderDraft(
  row: CertificateReminderRow,
  language: ReminderLanguage,
  options: { entityName?: string; today: string },
): CertificateReminderDraft | null {
  if (!needsCertificateReminder(row.state)) return null;
  const entity = (options.entityName || '').trim();
  const signature = entity
    ? (certificateLetter.t('certificateReminder.kindRegards', { entity }, language))
    : (certificateLetter.t('certificateReminder.kindRegards2', undefined, language));
  const subject = certificateLetter.t('certificateReminder.requestUpdatedTaxExemptionCertificate', { customer: row.customer }, language);
  const records = { number: recorded(row.number, language), expires: recorded(row.expires, language), today: options.today };
  const body = [
    certificateLetter.t('certificateReminder.hello', { customer: row.customer }, language),
    '',
    certificateLetter.t(row.state === 'No expiry recorded' ? 'certificateReminder.recordsShowNoExpiry' : 'certificateReminder.recordsShow', records, language),
    certificateLetter.t('certificateReminder.pleaseSendUsCurrentTax', undefined, language),
    certificateLetter.t('certificateReminder.thisLetterRequestOnlyNot', undefined, language),
    '',
    signature,
  ].join('\n');
  const email = (row.email || '').trim();
  return {
    id: row.id || row.customer,
    customer: row.customer,
    language,
    subject,
    body,
    ...(email ? { mailto: `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}` } : {}),
  };
}

/** The rows that need a letter, in the report's own order. */
export function certificateReminderRows(
  rows: readonly CertificateReminderRow[],
  language: ReminderLanguage,
  options: { entityName?: string; today: string },
): CertificateReminderDraft[] {
  const drafts: CertificateReminderDraft[] = [];
  for (const row of rows) {
    const draft = certificateReminderDraft(row, language, options);
    if (draft) drafts.push(draft);
  }
  return drafts;
}

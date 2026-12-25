import { emailsRows, emailsWords } from '../locales/both/emails';
import { BASE_LANGUAGE, isLanguage, LANGUAGES, type Language } from '../locales/config';
import { trimEndChar } from './textShape';
export type OnboardingEmailDay = 1 | 3 | 7;

/** What a person chose for one set of books, on their own profile (`setupEmails`). No row: no emails. */
export interface SetupEmailChoice { since: string; language: Language }

/** The choice stored on a profile for one set of books, or null: off. */
export function setupEmailChoice(profile: unknown, workspaceId: string | null | undefined): SetupEmailChoice | null {
  const stored = (profile as { setupEmails?: Record<string, Partial<SetupEmailChoice> | undefined> } | null | undefined)?.setupEmails?.[workspaceId || ''];
  if (!stored || typeof stored !== 'object' || !Number.isFinite(Date.parse(String(stored.since)))) return null;
  return { since: String(stored.since), language: isLanguage(stored.language) ? stored.language : BASE_LANGUAGE };
}

export interface OnboardingEmailContext {
  ownerName: string;
  workspaceName: string;
  appOrigin: string;
}

export interface OnboardingEmailText {
  subject: string;
  plainText: string;
  ctaLabel: string;
}

export interface RenderedOnboardingEmail {
  day: OnboardingEmailDay;
  slug: string;
  subjectEn: string;
  subjectHe: string;
  plainTextEn: string;
  plainTextHe: string;
  ctaPath: string;
  ctaLabelEn: string;
  ctaLabelHe: string;
  /** Every supported language's copy, so a reader in Spanish or Hebrew gets the same email in their own words. */
  byLanguage: Record<Language, OnboardingEmailText>;
}

function cleanText(input: string, fallback: string): string {
  const trimmed = input.replace(/[\r\n<>]+/g, ' ').trim();
  return trimmed || fallback;
}

/** G-8: the day 1, 3 and 7 emails, in every supported language. `onboardingEmailService.ts` sends them to an owner who asked. */
export function buildOnboardingEmails(context: OnboardingEmailContext): RenderedOnboardingEmail[] {
  const owner = cleanText(context.ownerName, 'Owner');
  const books = cleanText(context.workspaceName, 'Your workspace');
  const base = trimEndChar(context.appOrigin, '/') || 'https://app.ledgerflow.example';

  type EmailRowKey = keyof typeof emailsRows;
  const textFor = (language: Language, subjectKey: EmailRowKey, bodyKeys: readonly [EmailRowKey, EmailRowKey, EmailRowKey, EmailRowKey, EmailRowKey, EmailRowKey], ctaKey: EmailRowKey): OnboardingEmailText => {
    const row = (id: EmailRowKey) => emailsRows[id];
    const off = ['', emailsWords.t('onboardingEmails.turnOff', { base }, language)];
    const plainText = [
      emailsWords.t(bodyKeys[0], { owner }, language),
      '',
      emailsWords.t(bodyKeys[1], { books }, language),
      row(bodyKeys[2])[language] ?? row(bodyKeys[2]).en,
      row(bodyKeys[3])[language] ?? row(bodyKeys[3]).en,
      row(bodyKeys[4])[language] ?? row(bodyKeys[4]).en,
      '',
      emailsWords.t(bodyKeys[5], { base }, language),
      ...off,
    ].join('\n');
    return {
      subject: emailsWords.t(subjectKey, { books }, language),
      plainText,
      ctaLabel: row(ctaKey)[language] ?? row(ctaKey).en,
    };
  };

  const emails: Array<{ day: OnboardingEmailDay; slug: string; ctaPath: string; subjectKey: EmailRowKey; bodyKeys: readonly [EmailRowKey, EmailRowKey, EmailRowKey, EmailRowKey, EmailRowKey, EmailRowKey]; ctaKey: EmailRowKey }> = [
    { day: 1, slug: 'day-1-chart-and-company', ctaPath: '/#dashboard', subjectKey: 'onboardingEmails.subjectEn', bodyKeys: ['onboardingEmails.plainTextEn.1', 'onboardingEmails.plainTextEn.3', 'onboardingEmails.plainTextEn.4', 'onboardingEmails.plainTextEn.5', 'onboardingEmails.plainTextEn.6', 'onboardingEmails.plainTextEn.8'], ctaKey: 'onboardingEmails.ctaLabelEn' },
    { day: 3, slug: 'day-3-bank-and-import', ctaPath: '/#banking', subjectKey: 'onboardingEmails.subjectEn2', bodyKeys: ['onboardingEmails.plainTextEn.1', 'onboardingEmails.plainTextEn.32', 'onboardingEmails.plainTextEn.42', 'onboardingEmails.plainTextEn.52', 'onboardingEmails.plainTextEn.62', 'onboardingEmails.plainTextEn.82'], ctaKey: 'onboardingEmails.ctaLabelEn2' },
    { day: 7, slug: 'day-7-first-invoice-report-and-backup', ctaPath: '/#reports', subjectKey: 'onboardingEmails.subjectEn3', bodyKeys: ['onboardingEmails.plainTextEn.1', 'onboardingEmails.plainTextEn.33', 'onboardingEmails.plainTextEn.43', 'onboardingEmails.plainTextEn.53', 'onboardingEmails.plainTextEn.63', 'onboardingEmails.plainTextEn.83'], ctaKey: 'onboardingEmails.ctaLabelEn3' },
  ];

  return emails.map(email => {
    const byLanguage = Object.fromEntries(
      LANGUAGES.map(language => [language, textFor(language, email.subjectKey, email.bodyKeys, email.ctaKey)]),
    ) as Record<Language, OnboardingEmailText>;
    return {
      day: email.day,
      slug: email.slug,
      subjectEn: byLanguage.en.subject,
      subjectHe: byLanguage.he.subject,
      plainTextEn: byLanguage.en.plainText,
      plainTextHe: byLanguage.he.plainText,
      ctaPath: email.ctaPath,
      ctaLabelEn: byLanguage.en.ctaLabel,
      ctaLabelHe: byLanguage.he.ctaLabel,
      byLanguage,
    };
  });
}

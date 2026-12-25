import { emailsRows, emailsWords } from '../locales/both/emails';
import { BASE_LANGUAGE, isLanguage, type Language } from '../locales/config';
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
}

function cleanText(input: string, fallback: string): string {
  const trimmed = input.replace(/[\r\n<>]+/g, ' ').trim();
  return trimmed || fallback;
}

/** G-8: the day 1, 3 and 7 emails, in English and Hebrew. `onboardingEmailService.ts` sends them to an owner who asked. */
export function buildOnboardingEmails(context: OnboardingEmailContext): RenderedOnboardingEmail[] {
  const owner = cleanText(context.ownerName, 'Owner');
  const books = cleanText(context.workspaceName, 'Your workspace');
  const base = trimEndChar(context.appOrigin, '/') || 'https://app.ledgerflow.example';

  const offEn = ['', emailsWords.t('onboardingEmails.turnOff', { base }, 'en')];
  const offHe = ['', emailsWords.t('onboardingEmails.turnOff', { base }, 'he')];

  return [
    {
      day: 1,
      slug: 'day-1-chart-and-company',
      subjectEn: emailsWords.t('onboardingEmails.subjectEn', { books }, 'en'),
      subjectHe: emailsWords.t('onboardingEmails.subjectEn', { books }, 'he'),
      plainTextEn: [
        emailsWords.t('onboardingEmails.plainTextEn.1', { owner }, 'en'),
        '',
        emailsWords.t('onboardingEmails.plainTextEn.3', { books }, 'en'),
        emailsRows['onboardingEmails.plainTextEn.4'].en,
        emailsRows['onboardingEmails.plainTextEn.5'].en,
        emailsRows['onboardingEmails.plainTextEn.6'].en,
        '',
        emailsWords.t('onboardingEmails.plainTextEn.8', { base }, 'en'),
        ...offEn,
      ].join('\n'),
      plainTextHe: [
        emailsWords.t('onboardingEmails.plainTextEn.1', { owner }, 'he'),
        '',
        emailsWords.t('onboardingEmails.plainTextEn.3', { books }, 'he'),
        emailsRows['onboardingEmails.plainTextEn.4'].he,
        emailsRows['onboardingEmails.plainTextEn.5'].he,
        emailsRows['onboardingEmails.plainTextEn.6'].he,
        '',
        emailsWords.t('onboardingEmails.plainTextEn.8', { base }, 'he'),
        ...offHe,
      ].join('\n'),
      ctaPath: '/#dashboard',
      ctaLabelEn: emailsRows['onboardingEmails.ctaLabelEn'].en,
      ctaLabelHe: emailsRows['onboardingEmails.ctaLabelEn'].he,
    },
    {
      day: 3,
      slug: 'day-3-bank-and-import',
      subjectEn: emailsWords.t('onboardingEmails.subjectEn2', { books }, 'en'),
      subjectHe: emailsWords.t('onboardingEmails.subjectEn2', { books }, 'he'),
      plainTextEn: [
        emailsWords.t('onboardingEmails.plainTextEn.1', { owner }, 'en'),
        '',
        emailsWords.t('onboardingEmails.plainTextEn.32', { books }, 'en'),
        emailsRows['onboardingEmails.plainTextEn.42'].en,
        emailsRows['onboardingEmails.plainTextEn.52'].en,
        emailsRows['onboardingEmails.plainTextEn.62'].en,
        '',
        emailsWords.t('onboardingEmails.plainTextEn.82', { base }, 'en'),
        ...offEn,
      ].join('\n'),
      plainTextHe: [
        emailsWords.t('onboardingEmails.plainTextEn.1', { owner }, 'he'),
        '',
        emailsWords.t('onboardingEmails.plainTextEn.32', { books }, 'he'),
        emailsRows['onboardingEmails.plainTextEn.42'].he,
        emailsRows['onboardingEmails.plainTextEn.52'].he,
        emailsRows['onboardingEmails.plainTextEn.62'].he,
        '',
        emailsWords.t('onboardingEmails.plainTextEn.82', { base }, 'he'),
        ...offHe,
      ].join('\n'),
      ctaPath: '/#banking',
      ctaLabelEn: emailsRows['onboardingEmails.ctaLabelEn2'].en,
      ctaLabelHe: emailsRows['onboardingEmails.ctaLabelEn2'].he,
    },
    {
      day: 7,
      slug: 'day-7-first-invoice-report-and-backup',
      subjectEn: emailsWords.t('onboardingEmails.subjectEn3', { books }, 'en'),
      subjectHe: emailsWords.t('onboardingEmails.subjectEn3', { books }, 'he'),
      plainTextEn: [
        emailsWords.t('onboardingEmails.plainTextEn.1', { owner }, 'en'),
        '',
        emailsWords.t('onboardingEmails.plainTextEn.33', { books }, 'en'),
        emailsRows['onboardingEmails.plainTextEn.43'].en,
        emailsRows['onboardingEmails.plainTextEn.53'].en,
        emailsRows['onboardingEmails.plainTextEn.63'].en,
        '',
        emailsWords.t('onboardingEmails.plainTextEn.83', { base }, 'en'),
        ...offEn,
      ].join('\n'),
      plainTextHe: [
        emailsWords.t('onboardingEmails.plainTextEn.1', { owner }, 'he'),
        '',
        emailsWords.t('onboardingEmails.plainTextEn.33', { books }, 'he'),
        emailsRows['onboardingEmails.plainTextEn.43'].he,
        emailsRows['onboardingEmails.plainTextEn.53'].he,
        emailsRows['onboardingEmails.plainTextEn.63'].he,
        '',
        emailsWords.t('onboardingEmails.plainTextEn.83', { base }, 'he'),
        ...offHe,
      ].join('\n'),
      ctaPath: '/#reports',
      ctaLabelEn: emailsRows['onboardingEmails.ctaLabelEn3'].en,
      ctaLabelHe: emailsRows['onboardingEmails.ctaLabelEn3'].he,
    },
  ];
}

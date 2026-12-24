import { refusalsRows } from '../locales/both/refusals';
import { serverWords } from '../locales/serverAnswer';
import { describeError, errorMessage, type DescribedError } from './errorRemedies';
import { localized } from '../locales/config';
import type { UiLanguage } from './i18n/uiLanguage';

// These messages come from createPaymentInTransaction via payment.receive and the payment route.
// Keep their copy with the lazy Sales/Purchases screens, not in the bootstrap error dictionary.
const PAYMENT_REFUSALS: ReadonlyArray<{ match: RegExp; en: DescribedError; he: DescribedError }> = [
  {
    match: /^overpayment not allowed: allocation of /i,
    en: {
      title: refusalsRows['paymentRefusals.title'].en,
      remedy: refusalsRows['paymentRefusals.remedy'].en,
    },
    he: {
      title: refusalsRows['paymentRefusals.title'].he,
      remedy: refusalsRows['paymentRefusals.remedy'].he,
    },
  },
  {
    match: /^total allocated amount \(\d+ cents\) exceeds payment amount \(\d+ cents\)$/i,
    en: {
      title: refusalsRows['paymentRefusals.title2'].en,
      remedy: refusalsRows['paymentRefusals.remedy2'].en,
    },
    he: {
      title: refusalsRows['paymentRefusals.title2'].he,
      remedy: refusalsRows['paymentRefusals.remedy2'].he,
    },
  },
  {
    match: /^cannot record a payment against a (draft|void) document$/i,
    en: {
      title: refusalsRows['paymentRefusals.title3'].en,
      remedy: refusalsRows['paymentRefusals.remedy3'].en,
    },
    he: {
      title: refusalsRows['paymentRefusals.title3'].he,
      remedy: refusalsRows['paymentRefusals.remedy3'].he,
    },
  },
  {
    match: /^one payment can only pay documents in the same currency \(and exchange rate\); record separate payments$/i,
    en: {
      title: refusalsRows['paymentRefusals.title4'].en,
      remedy: refusalsRows['paymentRefusals.remedy4'].en,
    },
    he: {
      title: refusalsRows['paymentRefusals.title4'].he,
      remedy: refusalsRows['paymentRefusals.remedy4'].he,
    },
  },
];

export function describePaymentRefusal(error: unknown, language: UiLanguage): DescribedError {
  const message = serverWords(errorMessage(error));
  // Specific refusals win even if the message contains an internal identifier such as 'offline'.
  const result = PAYMENT_REFUSALS.find(({ match }) => match.test(message));
  return result ? { ...localized(result, language) } : describeError(error, 'create', language);
}

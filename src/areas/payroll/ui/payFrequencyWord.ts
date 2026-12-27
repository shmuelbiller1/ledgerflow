import type { Employee } from '../../../types';
import { payFrequencyOf } from '../domain/payFrequency';
import { hrWords } from '../../../locales/areas/hr';

/** How often somebody is paid, inside a sentence. The saved value stays as it is; only its name is translated. */
export function payFrequencyWord(frequency: Employee['payFrequency']): string {
  switch (payFrequencyOf(frequency)) {
    case 'Weekly': return hrWords.t('payFrequency.weekly');
    case 'Bi-Weekly': return hrWords.t('payFrequency.biWeekly');
    case 'Semi-Monthly': return hrWords.t('payFrequency.semiMonthly');
    default: return hrWords.t('payFrequency.monthly');
  }
}

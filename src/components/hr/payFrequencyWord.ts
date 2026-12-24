import type { Employee } from '../../types';
import { hrWords } from '../../locales/areas/hr';

/** How often somebody is paid, inside a sentence. The saved value stays as it is; only its name is translated. */
export function payFrequencyWord(frequency: Employee['payFrequency']): string {
  if (frequency === 'Weekly') return hrWords.t('payFrequency.weekly');
  return hrWords.t(frequency === 'Bi-Weekly' ? 'payFrequency.biWeekly' : 'payFrequency.monthly');
}

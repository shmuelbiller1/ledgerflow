/** The exchange rate of a day, from the free rate services (each call has its own time limit). Never a guess: undefined when none answers. */
import { logger } from '../utils/logger';
import { lookupFreeFxRate } from './freeFxRates';

export const dayRateSource = { read: (currency: string, home: string, date: string): Promise<number | undefined> => lookupFreeFxRate(currency, home, date) };

export async function dayRateOf(currency: string, home: string, date: string): Promise<number | undefined> {
  try {
    const rate = await dayRateSource.read(currency, home, date);
    return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : undefined;
  } catch (error) {
    logger.warn('no exchange rate for a bank line', { currency, home, date, error });
    return undefined;
  }
}

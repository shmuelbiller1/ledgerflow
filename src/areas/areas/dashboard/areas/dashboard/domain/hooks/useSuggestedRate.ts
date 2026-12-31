import { useEffect, useRef, useState } from 'react';
import { fetchLiveRate, lastUsedRate, rateOn } from '../lib/exchangeRates';
import { getLocalDateISO } from '../lib/utils';
import { actionsWords } from '../locales/areas/actions';

interface Options {
  currency: string;
  homeCurrency: string;
  /** False once the person typed a rate, or for a document that already exists. */
  enabled: boolean;
  docs: Array<{ currency?: string; exchangeRate?: number; date?: string }>;
  /** BM-06: with where the rate came from and the day it is for */
  onRate: (rate: number, from: { source: 'last-used' | 'live' | 'books-on-date'; date: string }) => void;
  /** The document's date: a past one gets the rate used on (or just before) that day, not today's (K-29). */
  date?: string;
}

/**
 * Fills the exchange rate when a document switches to another currency (BA-06, I-23): the last
 * rate used for it straight away, then today's rate when the rate service answers. Returns a short
 * note saying where the rate came from (null when nothing was filled).
 */
export function useSuggestedRate({ currency, homeCurrency, enabled, docs, onRate, date }: Options): string | null {
  const [note, setNote] = useState<string | null>(null);
  const latest = useRef({ docs, onRate });
  useEffect(() => { latest.current = { docs, onRate }; });

  useEffect(() => {
    if (!enabled || !currency || currency === homeCurrency) return;
    let cancelled = false;
    const day = (date || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day < getLocalDateISO()) {
      // a back-dated document: today's rate would be wrong; the rate the books used around that day
      void Promise.resolve().then(() => {
        if (cancelled) return;
        const used = rateOn(currency, day, latest.current.docs);
        if (used) { latest.current.onRate(used.rate, { source: 'books-on-date', date: used.date }); setNote(used.date === day ? actionsWords.t('useSuggestedRate.rateUsed', { day }) : actionsWords.t('useSuggestedRate.rateUsedClosestBefore', { date: used.date, day })); }
        else setNote(actionsWords.t('useSuggestedRate.noRateRecordedBeforeType', { currency, day }));
      });
      return () => { cancelled = true; };
    }
    void Promise.resolve().then(async () => {
      const last = lastUsedRate(currency, latest.current.docs);
      if (last && !cancelled) { latest.current.onRate(last, { source: 'last-used', date: getLocalDateISO() }); setNote(actionsWords.t('useSuggestedRate.lastRateUsed', { currency })); }
      const live = await fetchLiveRate(currency, homeCurrency);
      if (live && !cancelled) { latest.current.onRate(live, { source: 'live', date: getLocalDateISO() }); setNote(actionsWords.t('useSuggestedRate.todaysRate', { currency })); }
      else if (!last && !cancelled) setNote(actionsWords.t('useSuggestedRate.noRateFoundType', { currency }));
    });
    return () => { cancelled = true; };
  }, [currency, homeCurrency, enabled, date]);

  return enabled && currency !== homeCurrency ? note : null;
}

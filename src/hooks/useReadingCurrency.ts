import { useCallback, useEffect, useMemo, useState } from 'react';
import { useBookCurrency } from './useBookCurrency';
import { formatCurrency } from '../lib/moneyFormat';
import { getLocalDateISO } from '../lib/utils';
import { fetchReadingRate, rateDay, readingFormatter, READABLE_REPORTS, typedRate, type ReportMoney } from '../lib/readingCurrency';

export interface ReadingCurrency {
  /** this report can be read in another currency */
  offered: boolean;
  home: string;
  currency: string;
  pick: (currency: string) => void;
  day: string;
  /** 1 home in `currency`; null while it is looked up, or when there is none */
  rate: number | null;
  looking: boolean;
  typed: string;
  typeRate: (text: string) => void;
  money: { format: ReportMoney; onShown: (shown: { asOf?: string; suggested?: string }) => void };
}

/** The currency the Reports page is read in, for this visit (ANY-9). See lib/readingCurrency.ts. */
export function useReadingCurrency(report: string, periodEnd: string): ReadingCurrency {
  const home = useBookCurrency();
  const [picked, setPicked] = useState<string | null>(null);
  const [shown, setShown] = useState<{ asOf?: string; suggested?: string }>({});
  const [found, setFound] = useState<Record<string, number | null>>({});
  const [typedFor, setTypedFor] = useState<Record<string, string>>({});
  const onShown = useCallback((next: { asOf?: string; suggested?: string }) => setShown(next), []);

  const offered = READABLE_REPORTS.has(report);
  const currency = offered ? (picked ?? shown.suggested ?? home) : home;
  const foreign = currency !== home;
  const today = getLocalDateISO();
  const day = rateDay(shown.asOf || periodEnd, today);
  const key = `${home}|${currency}|${day}`;
  const known = key in found;

  useEffect(() => {
    if (!foreign || known) return;
    let live = true;
    void fetchReadingRate(home, currency, day, today).then(rate => { if (live) setFound(all => ({ ...all, [key]: rate })); });
    return () => { live = false; };
  }, [foreign, known, home, currency, day, today, key]);

  const typed = typedFor[key] ?? '';
  const rate = foreign ? typedRate(typed) ?? found[key] ?? null : null;
  const money = useMemo(
    () => ({ format: rate === null ? formatCurrency : readingFormatter(home, currency, rate), onShown }),
    [rate, home, currency, onShown],
  );
  return {
    offered, home, currency, day, rate, typed, money,
    pick: setPicked,
    looking: foreign && !known && rate === null,
    typeRate: text => setTypedFor(all => ({ ...all, [key]: text })),
  };
}

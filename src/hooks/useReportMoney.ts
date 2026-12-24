import { createContext, useContext, useEffect } from 'react';
import { formatCurrency } from '../lib/moneyFormat';
import type { ReportMoney } from '../lib/readingCurrency';

interface Shown { asOf?: string; suggested?: string }

/** How the report on screen prints money (ANY-9). Outside the Reports page: in the currency of the amount. */
export const ReportMoneyContext = createContext<{ format: ReportMoney; onShown: (shown: Shown) => void }>({
  format: formatCurrency, onShown: () => undefined,
});

/**
 * The money formatter of a report. A report with a date of its own says which (`asOf`), so the rate is that day's; one
 * about a single label value says that value's own currency (`suggested`), which it is then shown in at first.
 */
export function useReportMoney({ asOf, suggested }: Shown = {}): ReportMoney {
  const { format, onShown } = useContext(ReportMoneyContext);
  useEffect(() => {
    if (!asOf && !suggested) return;
    onShown({ asOf, suggested });
    return () => onShown({});
  }, [asOf, suggested, onShown]);
  return format;
}

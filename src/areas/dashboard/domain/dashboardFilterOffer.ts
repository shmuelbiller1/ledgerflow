/* FILTERS: the dashboard filter offer Flo returns, parsed on the server and in the browser.
 * Kept free of runCommand so the standalone server bundle never reaches browser-only modules. */
/** FILTERS: the dashboard filter Flo offered, exactly as the chat card applies it (kept in the person's browser). */
export interface DashboardFilterOffer {
  /** true for "back to normal": the card clears the filter the person has in their browser. */
  clear?: true;
  filter: { range: 'month' | 'quarter' | 'year' | 'custom'; period?: { startDate: string; endDate: string }; labels: string | null; accountIds: string[]; accounts: Array<{ id: string; name: string }> };
  period: { startDate: string; endDate: string };
  follows: string[];
  cannotNarrow: string[];
}

/** The server's filter offer, or nothing when it is not whole: a half-known filter is not something to apply. */
export function safeDashboardFilterOffer(value: unknown): DashboardFilterOffer | undefined {
  const offer = value as Partial<DashboardFilterOffer> | null | undefined;
  const f = offer?.filter;
  if (offer?.clear === true) {
    // a clear offer carries no filter of its own: the card only removes the stored one
    return {
      clear: true,
      filter: { range: 'month', labels: null, accountIds: [], accounts: [] },
      period: { startDate: '', endDate: '' },
      follows: [],
      cannotNarrow: [],
    };
  }
  const day = (d: unknown) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
  if (!f || !['month', 'quarter', 'year', 'custom'].includes(String(f.range)) || !day(offer?.period?.startDate) || !day(offer?.period?.endDate)) return undefined;
  if (f.range === 'custom' && !(day(f.period?.startDate) && day(f.period?.endDate))) return undefined;
  return {
    ...(offer?.clear === true ? { clear: true as const } : {}),
    filter: {
      range: f.range as DashboardFilterOffer['filter']['range'],
      ...(f.period ? { period: f.period } : {}),
      labels: typeof f.labels === 'string' && f.labels ? f.labels : null,
      accountIds: Array.isArray(f.accountIds) ? f.accountIds.filter((id): id is string => typeof id === 'string' && Boolean(id)) : [],
      accounts: Array.isArray(f.accounts) ? f.accounts.filter(a => a && typeof a.id === 'string').map(a => ({ id: a.id, name: typeof a.name === 'string' && a.name ? a.name : a.id })) : [],
    },
    period: { startDate: offer!.period!.startDate, endDate: offer!.period!.endDate },
    follows: Array.isArray(offer?.follows) ? offer!.follows.filter((n): n is string => typeof n === 'string') : [],
    cannotNarrow: Array.isArray(offer?.cannotNarrow) ? offer!.cannotNarrow.filter((n): n is string => typeof n === 'string') : [],
  };
}

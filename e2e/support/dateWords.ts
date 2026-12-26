/** How a stored day ("2026-02-28") or month ("2026-02") reads on a screen, in English or Hebrew. Other text comes back as it is. */
export function dateWords(value: string, he: boolean): string {
  const [, year, month, day] = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(value) ?? [];
  if (!year) return value;
  const at = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day ?? 1)));
  const words = (options: Intl.DateTimeFormatOptions) => at.toLocaleDateString(he ? 'he-IL' : 'en-US', { ...options, timeZone: 'UTC' });
  if (!day) return words({ month: 'long', year: 'numeric' });
  return he ? words({ day: 'numeric', month: 'short', year: 'numeric' }) : words({ day: '2-digit', month: 'short', year: 'numeric' });
}

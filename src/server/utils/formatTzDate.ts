export function formatTzDate(d: Date = new Date(), timezone = 'UTC'): string {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = formatter.formatToParts(d);
    const y = parts.find(p => p.type === 'year')?.value;
    const m = parts.find(p => p.type === 'month')?.value;
    const day = parts.find(p => p.type === 'day')?.value;
    if (y && m && day) return `${y}-${m}-${day}`;
  } catch {
    // an unknown zone name: the day in UTC, below
  }
  // A-231: the UTC day straight from the ISO form (no hand-built UTC getters); an invalid Date has no day
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}


import { format } from 'date-fns';

/** Render dates on vault records without claiming malformed values are valid dates. */
export function formatDocDate(value: unknown, pattern: string, fallback: string): string {
  if (!value) return fallback;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? fallback : format(parsed, pattern);
}

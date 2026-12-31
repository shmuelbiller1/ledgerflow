import { format } from 'date-fns';
import { formatDate } from '../../lib/utils';

/** Render dates on vault records without claiming malformed values are valid dates. With no pattern it is the person's own date format. */
export function formatDocDate(value: unknown, pattern: string, fallback: string): string {
  if (!value) return fallback;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? fallback : pattern ? format(parsed, pattern) : formatDate(parsed);
}

import { trailingNumberStart, trailingStateStart } from './textShape';
/**
 * Transaction enrichment (K-36): a readable payee name from a bank line's raw text —
 * "SQ *JOES COFFEE 4421 SEATTLE WA" → "Joes Coffee", "AMZN Mktp US*2K4L91TQ0" → "Amazon". Card
 * processor prefixes, card numbers, dates, store numbers and reference codes are removed; well-known
 * merchants get their usual name; Hebrew and other non-Latin text is kept as written. Display only:
 * the bank line keeps the bank's own text (matching and reconciliation use that).
 */

const KNOWN: Array<[RegExp, string]> = [
  [/\b(amzn|amazon)\b/i, 'Amazon'],
  [/\bgoogle\b/i, 'Google'],
  [/\b(apple\.com|itunes|apple)\b/i, 'Apple'],
  [/\buber\s*eats\b/i, 'Uber Eats'],
  [/\buber\b/i, 'Uber'],
  [/\blyft\b/i, 'Lyft'],
  [/\bstarbucks\b/i, 'Starbucks'],
  [/\bnetflix\b/i, 'Netflix'],
  [/\bspotify\b/i, 'Spotify'],
  [/\b(microsoft|msft)\b/i, 'Microsoft'],
  [/\badobe\b/i, 'Adobe'],
  [/\bshopify\b/i, 'Shopify'],
  [/\bzoom\.us\b|\bzoom video\b/i, 'Zoom'],
  [/\bslack\b/i, 'Slack'],
  [/\bdropbox\b/i, 'Dropbox'],
  [/\bwalmart|wal-mart\b/i, 'Walmart'],
  [/\bcostco\b/i, 'Costco'],
  [/\bairbnb\b/i, 'Airbnb'],
  [/\bfacebk|facebook|meta ads\b/i, 'Meta'],
  [/\blinkedin\b/i, 'LinkedIn'],
];

// card processors and payment rails that come before the merchant's own name
const PREFIX = /^(sq|tst|sp|pp|paypal|pos|pmt|ach|dd|card|debit|credit|purchase|recurring|visa|mc|mastercard)\s*\*\s*|^(pos|purchase|debit card purchase|card purchase|recurring payment|visa purchase|checkcard|chk card|ach)\s+/i;

const NOISE = [
  /\b(x{2,}|\*{2,})\d{2,4}\b/gi,          // XXXX1234 card numbers
  /\bcard\s*(?:(?:ending|no\.?)\s*)?\d{4}\b/gi,
  /\b\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?\b/g, // dates
  /#\s*\d+/g,                              // store numbers
  // MN1: all-digit codes (4421, 57444, 800, 00012345) go, but 1–2 digits are brand words
  // (24 HOUR FITNESS, 7-ELEVEN) and stay.
  /\b\d{3,}\b/g,
  // MN1: mixed letter+digit reference codes (2K4L91TQ0, XXXX1234) go; short brands (3M, A1,
  // 7UP, B2B, U2) stay. A 3-char token goes only with 2 digits anywhere in it (4X2, 42X),
  // a 4+ char token with 1+.
  /\b(?=[A-Z0-9]*\d[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{3,}\b/g,
  /\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{4,}\b/g,
  /\b(us|usa|ca|gb|uk|il)\b$/i,            // trailing country
];


const SUFFIX: Record<string, string> = { llc: 'LLC', inc: 'Inc', ltd: 'Ltd', co: 'Co', gmbh: 'GmbH', plc: 'PLC' };
const SMALL = new Set(['to', 'of', 'at', 'in', 'on', 'by', 'for', 'and', 'the']);

function titleCase(word: string, i: number): string {
  if (!/^[A-Za-z][A-Za-z'&.-]*$/.test(word)) return word; // leave non-Latin and mixed tokens alone
  const lower = word.toLowerCase().replace(/\.$/, '');
  if (SUFFIX[lower]) return SUFFIX[lower];
  if (i > 0 && SMALL.has(lower)) return lower;
  if (/[a-z]/.test(word) && /[A-Z]/.test(word.slice(1))) return word; // already mixed case (eBay, McDonald)
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

/** Where s.replace(/\s{2,}.*$/, …) would match: the first run of 2+ whitespace characters after
 * which no line break remains, or -1. One pass instead of a rescan from every space (Sonar S8786). */
export function wideGapStart(s: string): number {
  let lastBreak = -1;
  for (let i = 0; i < s.length; i++) if (/[\n\r\u2028\u2029]/.test(s[i])) lastBreak = i;
  let a = 0;
  while (a < s.length) {
    if (!/\s/.test(s[a])) { a++; continue; }
    let b = a;
    while (b < s.length && /\s/.test(s[b])) b++;
    if (b - a >= 2 && b > lastBreak) return a;
    a = b;
  }
  return -1;
}

/** A readable name for a bank line's text, or the text itself when nothing better can be said. */
export function cleanMerchantName(raw: string): string {
  const text = String(raw || '').trim();
  if (!text) return '';
  for (const [pattern, name] of KNOWN) if (pattern.test(text)) return name;
  // not Latin script at all (Hebrew, Arabic…): keep it, only tidy spaces and trailing numbers
  if (!/\p{L}/u.test(text)) return text; // no letters at all: nothing better to say
  if (!/[A-Za-z]/.test(text)) { const at = trailingNumberStart(text); return (at === -1 ? text : text.slice(0, at)).replace(/\s+/g, ' ').trim() || text; }

  let s = text;
  for (let before = ''; before !== s;) { before = s; s = s.replace(PREFIX, ''); } // "POS PURCHASE …"

  const gap = wideGapStart(s); // "NAME      CITY ST" → "NAME"
  if (gap !== -1 && /\b[A-Z]{2}\s*$/.test(s.slice(gap))) s = s.slice(0, gap);
  for (const n of NOISE) s = s.replace(n, ' ');
  s = s.replace(/[*_|]+/g, ' ').replace(/\s+/g, ' ').trim();
  // "JOES COFFEE SEATTLE WA": drop a trailing two-letter state (and the city before it only when the name has 3+ words)
  const stateAt = trailingStateStart(s);
  if (stateAt !== -1 && s.split(' ').length >= 3) s = s.slice(0, stateAt).split(' ').slice(0, -1).join(' ');
  s = s.replace(/(?<![\s,.-])[\s,.-]+$/, '').trim();
  if (s.length < 2) return text;
  return s.split(' ').map((w, i) => titleCase(w, i)).join(' ');
}

/** What kind of line it looks like, for a hint next to the name (or null). */
export function lineKind(raw: string): 'transfer' | 'fee' | 'payroll' | 'refund' | 'interest' | null {
  const t = String(raw || '').toLowerCase();
  if (/\b(refund|reversal|chargeback)\b/.test(t)) return 'refund';
  if (/\b(interest)\b/.test(t)) return 'interest';
  if (/\b(fee|charge|commission)\b/.test(t) && !/\bservice\b.*\bpayment\b/.test(t)) return 'fee';
  if (/\b(payroll|salary|wages)\b/.test(t)) return 'payroll';
  if (/\b(transfer|xfer|tfr|wire|zelle|venmo)\b/.test(t)) return 'transfer';
  return null;
}

import { normalizeSearchText } from '../../../lib/textNormalization';

/**
 * Steps 7 and 8: read a new customer or vendor from the text of a paper or an email, and find
 * contacts that may already be the same one. Only what the text holds: no amount, date, tax rate
 * or name is made up. The person confirms once; nothing here saves anything.
 */
export interface PartyProposal {
  name?: string;
  email?: string;
  phone?: string;
  address?: string;
  /** a tax or VAT number written on the paper */
  taxNumber?: string;
  /** how the vendor's papers state payment terms, as written (for example Net 30) */
  paymentTerms?: string;
  /** the bank details written on the bill or bank line */
  bankDetails?: { accountName?: string; accountNumber?: string; routingCode?: string };
  /** other names the paper uses for this contact */
  aliases: string[];
}

type Side = 'customer' | 'vendor';

const NAMES: Readonly<Record<Side, readonly string[]>> = {
  customer: ['customer', 'client', 'bill to', 'sold to', 'invoice to', 'buyer', 'customer name'],
  vendor: ['vendor', 'supplier', 'bill from', 'from', 'payee', 'vendor name', 'supplier name'],
};
const ALIAS_LABELS = ['also known as', 'trading as', 'a/k/a', 'aka', 'dba', 'operating as', 'operates as', 'alias', 'aliases'];
const PHONE_LABELS = ['phone', 'tel', 'telephone', 'mobile', 'phone number'];
const ADDRESS_LABELS = ['address', 'billing address'];
const TAX_LABELS = ['vat', 'vat number', 'vat/dealer number', 'tax id', 'tax number', 'tax registration'];
const TERMS_LABELS = ['terms', 'payment terms'];
const ACCOUNT_NAME_LABELS = ['account name', 'bank account name'];
const ACCOUNT_NUMBER_LABELS = ['account number', 'account no', 'account no.', 'iban'];
const ROUTING_LABELS = ['routing code', 'routing', 'sort code'];

const clean = (value: string) => value.trim().replace(/\s+/g, ' ');
const isLetterCode = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isDigitCode = (c: number) => c >= 48 && c <= 57;
const isLocalCode = (c: number) => isLetterCode(c) || isDigitCode(c) || c === 46 || c === 95 || c === 37 || c === 43 || c === 45;
const isDomainCode = (c: number) => isLetterCode(c) || isDigitCode(c) || c === 45;

/** The first email in text, in linear time so a long line cannot stall a save screen. */
export function firstEmail(text: string): string | undefined {
  let i = 0;
  while (i < text.length) {
    if (!isLocalCode(text.charCodeAt(i))) { i++; continue; }
    const start = i;
    while (i < text.length && isLocalCode(text.charCodeAt(i))) i++;
    if (i >= text.length || text[i] !== '@') continue;
    let j = i + 1;
    if (j >= text.length || !isDomainCode(text.charCodeAt(j))) { i = j; continue; }
    const segments: Array<{ end: number; lettersOnly: boolean; length: number }> = [];
    while (j < text.length) {
      const segmentStart = j;
      let lettersOnly = true;
      while (j < text.length && isDomainCode(text.charCodeAt(j))) {
        if (!isLetterCode(text.charCodeAt(j))) lettersOnly = false;
        j++;
      }
      segments.push({ end: j, lettersOnly, length: j - segmentStart });
      if (j < text.length && text[j] === '.' && j + 1 < text.length && isDomainCode(text.charCodeAt(j + 1))) { j++; continue; }
      break;
    }
    for (let k = segments.length - 1; k >= 1; k--) {
      const segment = segments[k];
      if (segment.lettersOnly && segment.length >= 2) return text.slice(start, segment.end);
    }
    i = j > i ? j : i + 1;
  }
  return undefined;
}

function labelValue(text: string, labels: readonly string[]): string {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const sep = line.search(/[:=]/);
    if (sep <= 0 || sep > 60) continue;
    if (labels.includes(clean(line.slice(0, sep)).toLowerCase())) return clean(line.slice(sep + 1));
  }
  return '';
}

function nameAndEmail(value: string): { name: string; email?: string } {
  const text = value.trim();
  const open = text.lastIndexOf('<');
  if (open >= 0 && text.endsWith('>')) {
    const inside = text.slice(open + 1, -1);
    const at = inside.indexOf('@');
    if (!inside.includes('>') && at > 0 && at < inside.length - 1) {
      return { name: clean(text.slice(0, open)), email: inside.trim().toLowerCase() };
    }
  }
  return { name: clean(value) };
}

/** Split an alias line into names: commas or semicolons, trimmed, no empties or repeats. */
export function parseAliases(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of String(text || '').split(/[,;]/)) {
    const alias = clean(raw).slice(0, 200);
    const key = normalizeSearchText(alias);
    if (!alias || seen.has(key)) continue;
    seen.add(key);
    out.push(alias);
  }
  return out.slice(0, 20);
}

function readText(text: string, side: Side): PartyProposal {
  const nameLine = labelValue(text, NAMES[side]);
  const parsedName = nameLine ? nameAndEmail(nameLine) : { name: '' };
  const emailLabel = labelValue(text, ['email', 'e-mail', 'email address', 'billing email']).toLowerCase();
  const email = (firstEmail(emailLabel) ?? firstEmail(text))?.toLowerCase();
  const aliasLine = labelValue(text, ALIAS_LABELS);
  const aliases = parseAliases(aliasLine).filter(alias => normalizeSearchText(alias) !== normalizeSearchText(parsedName.name));
  const phone = labelValue(text, PHONE_LABELS);
  const address = labelValue(text, ADDRESS_LABELS);
  const taxNumber = labelValue(text, TAX_LABELS);
  const paymentTerms = side === 'vendor' ? labelValue(text, TERMS_LABELS) : '';
  const accountName = side === 'vendor' ? labelValue(text, ACCOUNT_NAME_LABELS) : '';
  const accountNumber = side === 'vendor' ? labelValue(text, ACCOUNT_NUMBER_LABELS) : '';
  const routingCode = side === 'vendor' ? labelValue(text, ROUTING_LABELS) : '';
  const bankDetails = { ...(accountName ? { accountName } : {}), ...(accountNumber ? { accountNumber } : {}), ...(routingCode ? { routingCode } : {}) };
  return {
    ...(parsedName.name ? { name: parsedName.name } : {}),
    ...(parsedName.email || email ? { email: parsedName.email || email } : {}),
    ...(phone ? { phone } : {}),
    ...(address ? { address } : {}),
    ...(taxNumber ? { taxNumber } : {}),
    ...(paymentTerms ? { paymentTerms } : {}),
    ...(Object.keys(bankDetails).length ? { bankDetails } : {}),
    aliases,
  };
}

/** A customer or vendor proposed from an invoice, order, supplier bill, email or bank line text. */
export function proposePartyFromText(text: string, side: Side): PartyProposal {
  if (!text || !text.trim()) return { aliases: [] };
  return readText(text, side);
}

export interface PartyMatchInput {
  name?: string;
  email?: string;
  taxNumber?: string;
  aliases?: readonly string[];
  bankDetails?: { accountName?: string; accountNumber?: string; routingCode?: string };
}
export interface PartyMatch<T> {
  party: T;
  by: Array<'name' | 'alias' | 'email' | 'taxNumber' | 'bank'>;
}

type Matchable = {
  id: string;
  name?: string;
  status?: string;
  email?: string;
  taxNumber?: string;
  metadata?: unknown;
  bankDetails?: { accountName?: string; accountNumber?: string; routingCode?: string; accountNumberEnding?: string };
};

const fold = (text: unknown) => normalizeSearchText(String(text ?? '')).replace(/\s+/g, ' ').trim();
const digitsOf = (text: unknown) => String(text ?? '').replace(/\D/g, '');
const aliasesOf = (party: Matchable): string[] => {
  const raw = (party.metadata as { aliases?: unknown } | undefined)?.aliases;
  return Array.isArray(raw) ? raw.filter((a): a is string => typeof a === 'string') : [];
};

/**
 * Existing contacts that may be the one described. A match comes by name or alias, email, tax
 * number or bank account; archived contacts are skipped unless kept. Callers use it to offer the
 * existing contact, or to ask once when more than one could fit.
 */
export function findPartyMatches<T extends Matchable>(parties: readonly T[], input: PartyMatchInput, keepIds: readonly (string | undefined)[] = []): Array<PartyMatch<T>> {
  const live = parties.filter(p => (p.status !== 'inactive' && p.status !== 'archived') || keepIds.includes(p.id));
  const inputNames = [input.name, ...(input.aliases ?? [])].map(fold).filter(Boolean);
  const email = String(input.email ?? '').trim().toLowerCase();
  const tax = digitsOf(input.taxNumber);
  const bank = input.bankDetails ?? {};
  const bankNumber = digitsOf(bank.accountNumber);
  const routing = String(bank.routingCode ?? '').replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  const out: Array<PartyMatch<T>> = [];
  for (const party of live) {
    if (keepIds.includes(party.id)) continue;
    const by: PartyMatch<T>['by'] = [];
    const nameKey = fold(party.name);
    if (nameKey && inputNames.includes(nameKey)) by.push('name');
    else {
      const aliases = [party.name, ...aliasesOf(party)].map(fold).filter(Boolean);
      if (inputNames.some(n => aliases.includes(n))) by.push('alias');
    }
    if (email && String(party.email ?? '').trim().toLowerCase() === email) by.push('email');
    if (tax.length >= 5) {
      const partyTax = [party.taxNumber, (party.metadata as { vatNumber?: unknown } | undefined)?.vatNumber].map(digitsOf);
      if (partyTax.some(t => t.length >= 5 && t === tax)) by.push('taxNumber');
    }
    if (bankNumber.length >= 4 || routing) {
      const partyAccount = digitsOf(party.bankDetails?.accountNumber);
      const partyRouting = String(party.bankDetails?.routingCode ?? '').replace(/[^A-Za-z0-9]/g, '').toLowerCase();
      if ((bankNumber.length >= 4 && partyAccount && partyAccount === bankNumber) || (routing && partyRouting && partyRouting === routing)) by.push('bank');
    }
    if (by.length) out.push({ party, by });
  }
  return out;
}

/** What the person reads as a proposal: only the fields the text gave, each named. */
export function proposedFieldNames(proposal: PartyProposal): string[] {
  const names: string[] = [];
  if (proposal.name) names.push('name');
  if (proposal.email) names.push('email');
  if (proposal.phone) names.push('phone');
  if (proposal.address) names.push('address');
  if (proposal.taxNumber) names.push('taxNumber');
  if (proposal.aliases.length) names.push('aliases');
  return names;
}

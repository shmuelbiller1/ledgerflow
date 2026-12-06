/**
 * E-34: Generic SAF-T-like General Ledger XML export (`urn:OECD:StandardAuditFile-Taxation/2.00`).
 *
 * Exports chart of accounts (with opening/closing debit & credit balances), customers, suppliers,
 * and postable balanced general-ledger entries for a workspace, then validates the generated XML
 * against the SAF-T structural, referential, and debit/credit balance schema before returning.
 *
 * Money rule: every amount is kept in integer minor units of its explicit ISO-4217 currency and
 * formatted with `minorToMajor(minor, currency)` (0 decimals for JPY, 2 for USD/ILS/EUR, 3 for KWD).
 * Never hardcodes `/ 100`, `.toFixed(2)`, or `|| 'USD'`.
 */
import { BRAND } from '../config/brand';
import type { ChartAccount, Customer, Transaction, TransactionLine, Vendor } from '../types';
import { openingDebitCents } from './accountUtils';
import { currencyDigits } from './currencyMinorUnits';
import { isPostable, lineAmount } from './txFilters';

/** Exact integer string formatting of minor units using `currencyDigits(currency)` (0 for JPY, 2 for USD, 3 for KWD). */
export function formatMinorFixed(minorUnits: number, currency: string): string {
  const digits = currencyDigits(currency);
  const abs = Math.abs(Math.round(minorUnits));
  const sign = minorUnits < 0 ? '-' : '';
  if (digits === 0) return `${sign}${abs}`;
  const padded = String(abs).padStart(digits + 1, '0');
  return `${sign}${padded.slice(0, -digits)}.${padded.slice(-digits)}`;
}

function parseMajorFixedToMinor(formatted: string, currency: string): number {
  const digits = currencyDigits(currency);
  if (digits === 0) return Number(formatted);
  const [whole, frac = ''] = formatted.split('.');
  return Number(whole) * 10 ** digits + Number(frac.padEnd(digits, '0').slice(0, digits));
}

export const SAFT_NAMESPACE = 'urn:OECD:StandardAuditFile-Taxation/2.00';

export interface SaftLedgerInput {
  workspace: {
    id: string;
    name?: string;
    currency?: string;
    taxId?: string;
    country?: string;
    taxProfiles?: { books?: { place?: { country?: string } } };
  };
  accounts?: ChartAccount[];
  customers?: Customer[];
  vendors?: Vendor[];
  transactions?: Transaction[];
  /** Inclusive YYYY-MM-DD selection start; defaults to earliest postable entry date (or createdDate). */
  fromDate?: string;
  /** Inclusive YYYY-MM-DD selection end; defaults to latest postable entry date (or createdDate). */
  toDate?: string;
  /** YYYY-MM-DD creation date stamped in Header. */
  createdDate?: string;
}

export interface SaftSkippedItem {
  section: 'account' | 'customer' | 'vendor' | 'transaction';
  id: string;
  reason: string;
}

export interface SaftValidationResult {
  valid: boolean;
  errors: string[];
}

export interface SaftLedgerExportResult {
  xml: string;
  currency: string;
  counts: {
    accounts: number;
    customers: number;
    suppliers: number;
    entries: number;
    lines: number;
  };
  totals: {
    totalDebitMinor: number;
    totalCreditMinor: number;
    totalDebitFormatted: string;
    totalCreditFormatted: string;
  };
  skipped: SaftSkippedItem[];
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_CODE = /^[A-Z]{3}$/;

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Extract integer home-currency debit & credit minor units from a TransactionLine. */
function lineDebitCreditMinor(
  line: TransactionLine,
  tx: Transaction,
  homeCurrency: string,
): { debitMinor: number; creditMinor: number } {
  if (Number.isInteger(line.baseAmountCents) || (typeof line.amountCents === 'number' && line.amountCents !== 0)) {
    const homeSigned = lineAmount(line, tx, homeCurrency);
    const legacySide = (line as { type?: string }).type;
    if (legacySide === 'debit') return { debitMinor: Math.abs(homeSigned), creditMinor: 0 };
    if (legacySide === 'credit') return { debitMinor: 0, creditMinor: Math.abs(homeSigned) };
    return homeSigned >= 0 ? { debitMinor: homeSigned, creditMinor: 0 } : { debitMinor: 0, creditMinor: -homeSigned };
  }
  const explicitDebit = Math.round(Number(line.debitCents) || 0);
  const explicitCredit = Math.round(Number(line.creditCents) || 0);
  if (explicitDebit > 0 || explicitCredit > 0) {
    const netForeign = Math.max(0, explicitDebit) - Math.max(0, explicitCredit);
    const homeSigned = lineAmount({ ...line, amountCents: netForeign }, tx, homeCurrency);
    return homeSigned >= 0 ? { debitMinor: homeSigned, creditMinor: 0 } : { debitMinor: 0, creditMinor: -homeSigned };
  }
  return { debitMinor: 0, creditMinor: 0 };
}

function saftAccountType(type: string | undefined): string {
  switch ((type || '').toLowerCase()) {
    case 'asset': return 'Asset';
    case 'liability': return 'Liability';
    case 'equity': return 'Equity';
    case 'revenue':
    case 'income': return 'Revenue';
    case 'expense': return 'Expense';
    default: return 'GL';
  }
}

function readPartyTaxId(party: Customer | Vendor): string | undefined {
  const meta = party.metadata as Record<string, unknown> | undefined;
  const candidate = (party as { taxId?: unknown }).taxId ?? meta?.taxId ?? meta?.vatNumber;
  return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : undefined;
}

function readTxPartyId(tx: Transaction, field: 'customerId' | 'vendorId'): string | undefined {
  const meta = tx.metadata as Record<string, unknown> | undefined;
  const candidate = (tx as unknown as Record<string, unknown>)[field] ?? meta?.[field];
  return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : undefined;
}

function netToDebitCredit(netDebitMinusCreditMinor: number): { debit: number; credit: number } {
  return netDebitMinusCreditMinor >= 0
    ? { debit: netDebitMinusCreditMinor, credit: 0 }
    : { debit: 0, credit: -netDebitMinusCreditMinor };
}

export function buildSaftLedgerExport(input: SaftLedgerInput): SaftLedgerExportResult {
  const rawCurrency = (input.workspace.currency || '').trim().toUpperCase();
  if (!CURRENCY_CODE.test(rawCurrency)) {
    throw new Error('Workspace currency is required (3-letter ISO 4217 code) to build a SAF-T general ledger export.');
  }
  const rawCountry = (
    input.workspace.taxProfiles?.books?.place?.country ||
    input.workspace.country ||
    ''
  ).trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(rawCountry)) {
    throw new Error('Workspace country is required (2-letter ISO code in Tax Profiles or export selection) to build a SAF-T general ledger export.');
  }
  // Verify Intl knows the currency minor-unit digits up front
  const digits = currencyDigits(rawCurrency);
  if (!Number.isInteger(digits) || digits < 0) {
    throw new Error(`Unsupported workspace currency "${rawCurrency}".`);
  }

  const skipped: SaftSkippedItem[] = [];
  const allPostable: Transaction[] = [];
  for (const tx of input.transactions || []) {
    if (!tx || !tx.id) continue;
    if (!isPostable(tx)) {
      skipped.push({ section: 'transaction', id: tx.id, reason: `status "${tx.status || 'draft'}" is not postable` });
      continue;
    }
    const txDate = String(tx.date || '').slice(0, 10);
    if (!ISO_DATE.test(txDate)) {
      skipped.push({ section: 'transaction', id: tx.id, reason: 'missing or invalid YYYY-MM-DD date' });
      continue;
    }
    allPostable.push(tx);
  }

  const sortedDates = allPostable.map(t => String(t.date).slice(0, 10)).sort((a, b) => a.localeCompare(b));
  const createdDate = input.createdDate && ISO_DATE.test(input.createdDate)
    ? input.createdDate
    : sortedDates[sortedDates.length - 1] || '2026-01-01';
  const startDate = input.fromDate && ISO_DATE.test(input.fromDate)
    ? input.fromDate
    : sortedDates[0] || createdDate;
  const endDate = input.toDate && ISO_DATE.test(input.toDate)
    ? input.toDate
    : sortedDates[sortedDates.length - 1] || createdDate;
  if (startDate > endDate) {
    throw new Error(`SAF-T selection start date (${startDate}) cannot be after end date (${endDate}).`);
  }

  const accountById = new Map<string, { id: string; code: string; name: string; type: string }>();
  for (const acc of input.accounts || []) {
    if (!acc?.id) continue;
    const name = (acc.name || '').trim();
    if (!name) {
      skipped.push({ section: 'account', id: acc.id, reason: 'missing account name' });
      continue;
    }
    accountById.set(acc.id, {
      id: acc.id,
      code: (acc.code || acc.id).trim(),
      name,
      type: saftAccountType(acc.type),
    });
  }

  const customerIds = new Set<string>();
  const customersOut: Array<{ id: string; name: string; taxId?: string }> = [];
  for (const c of input.customers || []) {
    if (!c?.id) continue;
    const name = (c.name || '').trim();
    if (!name) {
      skipped.push({ section: 'customer', id: c.id, reason: 'missing customer name' });
      continue;
    }
    customerIds.add(c.id);
    const taxId = readPartyTaxId(c);
    customersOut.push({ id: c.id, name, ...(taxId ? { taxId } : {}) });
  }
  customersOut.sort((a, b) => a.id.localeCompare(b.id));

  const supplierIds = new Set<string>();
  const suppliersOut: Array<{ id: string; name: string; taxId?: string }> = [];
  for (const v of input.vendors || []) {
    if (!v?.id) continue;
    const name = (v.name || '').trim();
    if (!name) {
      skipped.push({ section: 'vendor', id: v.id, reason: 'missing vendor name' });
      continue;
    }
    supplierIds.add(v.id);
    const taxId = readPartyTaxId(v);
    suppliersOut.push({ id: v.id, name, ...(taxId ? { taxId } : {}) });
  }
  suppliersOut.sort((a, b) => a.id.localeCompare(b.id));

  // Compute opening (stored account opening + date < startDate) and period (startDate <= date <= endDate) balances per account
  const openingNetByAccount = new Map<string, number>();
  const closingNetByAccount = new Map<string, number>();
  for (const acc of input.accounts || []) {
    if (!acc?.id || !accountById.has(acc.id)) continue;
    const storedOpening = Math.round(openingDebitCents(acc));
    if (storedOpening !== 0) {
      openingNetByAccount.set(acc.id, storedOpening);
      closingNetByAccount.set(acc.id, storedOpening);
    }
  }

  interface PreparedLine {
    recordId: string;
    accountId: string;
    customerId?: string;
    supplierId?: string;
    description: string;
    debitMinor: number;
    creditMinor: number;
  }
  interface PreparedEntry {
    id: string;
    date: string;
    period: string;
    periodYear: string;
    description: string;
    lines: PreparedLine[];
  }

  const periodEntries: PreparedEntry[] = [];
  let totalDebitMinor = 0;
  let totalCreditMinor = 0;
  let totalExportedLines = 0;

  const orderedTxs = [...allPostable].sort((a, b) =>
    String(a.date).slice(0, 10).localeCompare(String(b.date).slice(0, 10)) || a.id.localeCompare(b.id),
  );

  for (const tx of orderedTxs) {
    const txDate = String(tx.date).slice(0, 10);
    if (txDate > endDate) continue;

    const rawLines = tx.lines || [];
    if (rawLines.length === 0) {
      skipped.push({ section: 'transaction', id: tx.id, reason: 'entry has no ledger lines' });
      continue;
    }

    let entryDebit = 0;
    let entryCredit = 0;
    const preparedLines: PreparedLine[] = [];

    for (const [idx, line] of rawLines.entries()) {
      const { debitMinor, creditMinor } = lineDebitCreditMinor(line, tx, rawCurrency);
      if (debitMinor === 0 && creditMinor === 0) continue;
      if (!line.accountId) {
        throw new Error(`Transaction "${tx.id}" line ${idx + 1} has no accountId.`);
      }
      if (!accountById.has(line.accountId)) {
        // Synthesize fallback account record if an entry references an uncatalogued account id so referential integrity holds
        accountById.set(line.accountId, {
          id: line.accountId,
          code: line.accountId,
          name: line.accountName?.trim() || line.accountId,
          type: 'GL',
        });
      }
      entryDebit += debitMinor;
      entryCredit += creditMinor;

      const rawCustId = readTxPartyId(tx, 'customerId');
      const rawVendId = readTxPartyId(tx, 'vendorId');
      const lineCustomerId = rawCustId && customerIds.has(rawCustId) ? rawCustId : undefined;
      const lineSupplierId = rawVendId && supplierIds.has(rawVendId) ? rawVendId : undefined;
      preparedLines.push({
        recordId: String(idx + 1),
        accountId: line.accountId,
        ...(lineCustomerId ? { customerId: lineCustomerId } : {}),
        ...(lineSupplierId ? { supplierId: lineSupplierId } : {}),
        description: (line.description || tx.description || 'Ledger line').trim(),
        debitMinor,
        creditMinor,
      });
    }

    if (preparedLines.length === 0) continue;
    if (entryDebit !== entryCredit) {
      throw new Error(
        `Transaction "${tx.id}" is out of balance: debit ${formatMinorFixed(entryDebit, rawCurrency)} != credit ${formatMinorFixed(entryCredit, rawCurrency)} ${rawCurrency}.`,
      );
    }

    for (const pl of preparedLines) {
      const delta = pl.debitMinor - pl.creditMinor;
      if (txDate < startDate) {
        openingNetByAccount.set(pl.accountId, (openingNetByAccount.get(pl.accountId) || 0) + delta);
      }
      closingNetByAccount.set(pl.accountId, (closingNetByAccount.get(pl.accountId) || 0) + delta);
    }

    if (txDate >= startDate) {
      totalDebitMinor += entryDebit;
      totalCreditMinor += entryCredit;
      totalExportedLines += preparedLines.length;
      periodEntries.push({
        id: tx.id,
        date: txDate,
        period: String(Number(txDate.slice(5, 7))),
        periodYear: txDate.slice(0, 4),
        description: (tx.description || tx.reference || tx.id).trim(),
        lines: preparedLines,
      });
    }
  }

  const fmt = (minor: number) => formatMinorFixed(minor, rawCurrency);
  const country = rawCountry;
  const companyName = (input.workspace.name || input.workspace.id).trim();
  const registrationNo = (input.workspace.taxId || input.workspace.id).trim();

  const accountsSorted = [...accountById.values()].sort((a, b) => a.id.localeCompare(b.id));

  const xmlParts: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<AuditFile xmlns="${SAFT_NAMESPACE}">`,
    '  <Header>',
    '    <AuditFileVersion>2.00</AuditFileVersion>',
    `    <AuditFileCountry>${escapeXml(country)}</AuditFileCountry>`,
    `    <AuditFileDateCreated>${escapeXml(createdDate)}</AuditFileDateCreated>`,
    `    <SoftwareCompanyName>${escapeXml(BRAND.name)}</SoftwareCompanyName>`,
    `    <SoftwareID>${escapeXml(BRAND.name)} General Ledger</SoftwareID>`,
    '    <SoftwareVersion>1.0</SoftwareVersion>',
    '    <Company>',
    `      <RegistrationNumber>${escapeXml(registrationNo)}</RegistrationNumber>`,
    `      <Name>${escapeXml(companyName)}</Name>`,
    '    </Company>',
    `    <DefaultCurrencyCode>${escapeXml(rawCurrency)}</DefaultCurrencyCode>`,
    '    <SelectionCriteria>',
    `      <SelectionStartDate>${escapeXml(startDate)}</SelectionStartDate>`,
    `      <SelectionEndDate>${escapeXml(endDate)}</SelectionEndDate>`,
    '    </SelectionCriteria>',
    '  </Header>',
    '  <MasterFiles>',
    '    <GeneralLedgerAccounts>',
  ];

  for (const acc of accountsSorted) {
    const open = netToDebitCredit(openingNetByAccount.get(acc.id) || 0);
    const close = netToDebitCredit(closingNetByAccount.get(acc.id) || 0);
    xmlParts.push(
      '      <Account>',
      `        <AccountID>${escapeXml(acc.id)}</AccountID>`,
      `        <AccountDescription>${escapeXml(acc.name)}</AccountDescription>`,
      `        <StandardAccountID>${escapeXml(acc.code)}</StandardAccountID>`,
      `        <AccountType>${escapeXml(acc.type)}</AccountType>`,
      `        <OpeningDebitBalance>${fmt(open.debit)}</OpeningDebitBalance>`,
      `        <OpeningCreditBalance>${fmt(open.credit)}</OpeningCreditBalance>`,
      `        <ClosingDebitBalance>${fmt(close.debit)}</ClosingDebitBalance>`,
      `        <ClosingCreditBalance>${fmt(close.credit)}</ClosingCreditBalance>`,
      '      </Account>',
    );
  }

  xmlParts.push('    </GeneralLedgerAccounts>', '    <Customers>');
  for (const c of customersOut) {
    xmlParts.push(
      '      <Customer>',
      `        <CustomerID>${escapeXml(c.id)}</CustomerID>`,
      `        <CompanyName>${escapeXml(c.name)}</CompanyName>`,
      ...(c.taxId ? [`        <CustomerTaxID>${escapeXml(c.taxId)}</CustomerTaxID>`] : []),
      '      </Customer>',
    );
  }

  xmlParts.push('    </Customers>', '    <Suppliers>');
  for (const s of suppliersOut) {
    xmlParts.push(
      '      <Supplier>',
      `        <SupplierID>${escapeXml(s.id)}</SupplierID>`,
      `        <CompanyName>${escapeXml(s.name)}</CompanyName>`,
      ...(s.taxId ? [`        <SupplierTaxID>${escapeXml(s.taxId)}</SupplierTaxID>`] : []),
      '      </Supplier>',
    );
  }

  xmlParts.push(
    '    </Suppliers>',
    '  </MasterFiles>',
    '  <GeneralLedgerEntries>',
    `    <NumberOfEntries>${periodEntries.length}</NumberOfEntries>`,
    `    <TotalDebit>${fmt(totalDebitMinor)}</TotalDebit>`,
    `    <TotalCredit>${fmt(totalCreditMinor)}</TotalCredit>`,
    '    <Journal>',
    '      <JournalID>GL</JournalID>',
    '      <Description>General Ledger</Description>',
  );

  for (const entry of periodEntries) {
    xmlParts.push(
      '      <Transaction>',
      `        <TransactionID>${escapeXml(entry.id)}</TransactionID>`,
      `        <Period>${escapeXml(entry.period)}</Period>`,
      `        <PeriodYear>${escapeXml(entry.periodYear)}</PeriodYear>`,
      `        <TransactionDate>${escapeXml(entry.date)}</TransactionDate>`,
      `        <Description>${escapeXml(entry.description)}</Description>`,
    );
    for (const line of entry.lines) {
      xmlParts.push(
        '        <Line>',
        `          <RecordID>${escapeXml(line.recordId)}</RecordID>`,
        `          <AccountID>${escapeXml(line.accountId)}</AccountID>`,
        ...(line.customerId ? [`          <CustomerID>${escapeXml(line.customerId)}</CustomerID>`] : []),
        ...(line.supplierId ? [`          <SupplierID>${escapeXml(line.supplierId)}</SupplierID>`] : []),
        `          <Description>${escapeXml(line.description)}</Description>`,
        ...(line.debitMinor > 0
          ? ['          <DebitAmount>', `            <Amount>${fmt(line.debitMinor)}</Amount>`, '          </DebitAmount>']
          : ['          <CreditAmount>', `            <Amount>${fmt(line.creditMinor)}</Amount>`, '          </CreditAmount>']),
        '        </Line>',
      );
    }
    xmlParts.push('      </Transaction>');
  }

  xmlParts.push(
    '    </Journal>',
    '  </GeneralLedgerEntries>',
    '</AuditFile>',
  );

  const xml = xmlParts.join('\n') + '\n';
  const validation = validateSaftLedgerXml(xml);
  if (!validation.valid) {
    throw new Error(`SAF-T schema validation failed: ${validation.errors.join('; ')}`);
  }

  return {
    xml,
    currency: rawCurrency,
    counts: {
      accounts: accountsSorted.length,
      customers: customersOut.length,
      suppliers: suppliersOut.length,
      entries: periodEntries.length,
      lines: totalExportedLines,
    },
    totals: {
      totalDebitMinor,
      totalCreditMinor,
      totalDebitFormatted: fmt(totalDebitMinor),
      totalCreditFormatted: fmt(totalCreditMinor),
    },
    skipped,
  };
}

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const isXmlNameStart = (code: number) =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 58;
const isXmlNameChar = (code: number) =>
  isXmlNameStart(code) || (code >= 48 && code <= 57) || code === 45 || code === 46;
const isXmlSpace = (code: number) => code === 32 || code === 9 || code === 10 || code === 13;

function parseXmlAttributes(raw: string): { attrs?: Record<string, string>; error?: string } {
  const attrs: Record<string, string> = {};
  let i = 0;
  const n = raw.length;
  while (i < n) {
    while (i < n && isXmlSpace(raw.charCodeAt(i))) i++;
    if (i >= n) break;
    if (!isXmlNameStart(raw.charCodeAt(i))) {
      return { error: `Unexpected attribute character "${raw[i]}"` };
    }
    const nameStart = i;
    i++;
    while (i < n && isXmlNameChar(raw.charCodeAt(i))) i++;
    const attrName = raw.slice(nameStart, i);
    while (i < n && isXmlSpace(raw.charCodeAt(i))) i++;
    if (raw[i] !== '=') return { error: `Expected "=" after attribute "${attrName}"` };
    i++;
    while (i < n && isXmlSpace(raw.charCodeAt(i))) i++;
    if (raw[i] !== '"') return { error: `Expected quoted value for attribute "${attrName}"` };
    i++;
    const valEnd = raw.indexOf('"', i);
    if (valEnd === -1) return { error: `Unclosed quote in attribute "${attrName}"` };
    attrs[attrName] = unescapeXml(raw.slice(i, valEnd));
    i = valEnd + 1;
  }
  return { attrs };
}

/** Linear-time O(n) strict XML tree parser (no backtracking regexes) for Node and browser runtimes. */
function parseStrictXml(xml: string): { root?: XmlNode; error?: string } {
  const trimmed = xml.trim();
  if (!trimmed.startsWith('<?xml ')) {
    return { error: 'Missing <?xml version="1.0" encoding="UTF-8"?> declaration' };
  }
  const declEnd = trimmed.indexOf('?>');
  if (declEnd === -1) {
    return { error: 'Unclosed <?xml ...?> declaration' };
  }
  const body = trimmed.slice(declEnd + 2).trim();
  const stack: XmlNode[] = [];
  let root: XmlNode | undefined;
  let cursor = 0;

  while (cursor < body.length) {
    const lt = body.indexOf('<', cursor);
    if (lt === -1) {
      const trailing = body.slice(cursor);
      if (trailing.trim()) {
        if (stack.length === 0) return { error: 'Unexpected text outside root element' };
        stack[stack.length - 1].text += unescapeXml(trailing);
      }
      break;
    }
    if (lt > cursor) {
      const chunk = body.slice(cursor, lt);
      if (stack.length > 0) stack[stack.length - 1].text += unescapeXml(chunk);
      else if (chunk.trim()) return { error: 'Unexpected text outside root element' };
    }
    const gt = body.indexOf('>', lt + 1);
    if (gt === -1) {
      return { error: `Unclosed XML tag at offset ${lt}` };
    }
    const inner = body.slice(lt + 1, gt);
    cursor = gt + 1;

    if (inner.startsWith('/')) {
      const tag = inner.slice(1).trim();
      const top = stack.pop();
      if (!top || top.tag !== tag) {
        return { error: `Mismatched closing tag </${tag}> (expected </${top?.tag || 'none'}>)` };
      }
      continue;
    }

    const selfClosing = inner.endsWith('/');
    const tagContent = selfClosing ? inner.slice(0, -1) : inner;
    if (!tagContent.length || !isXmlNameStart(tagContent.charCodeAt(0))) {
      return { error: `Invalid XML tag syntax at offset ${lt}` };
    }
    let nameEnd = 1;
    while (nameEnd < tagContent.length && isXmlNameChar(tagContent.charCodeAt(nameEnd))) nameEnd++;
    const tag = tagContent.slice(0, nameEnd);
    const attrSlice = tagContent.slice(nameEnd);
    if (attrSlice.length > 0 && !isXmlSpace(attrSlice.charCodeAt(0))) {
      return { error: `Unexpected character in tag <${tag}>` };
    }
    const parsedAttrs = parseXmlAttributes(attrSlice);
    if (parsedAttrs.error || !parsedAttrs.attrs) {
      return { error: parsedAttrs.error || `Invalid attributes on <${tag}>` };
    }

    const node: XmlNode = { tag, attrs: parsedAttrs.attrs, children: [], text: '' };
    if (stack.length === 0) {
      if (root) return { error: 'Multiple root elements in XML' };
      root = node;
    } else {
      stack[stack.length - 1].children.push(node);
    }
    if (!selfClosing) stack.push(node);
  }

  if (stack.length > 0) return { error: `Unclosed XML element <${stack[stack.length - 1].tag}>` };
  if (!root) return { error: 'Empty XML document' };
  return { root };
}

const child = (node: XmlNode | undefined, tag: string) => node?.children.find(c => c.tag === tag);
const childrenOf = (node: XmlNode | undefined, tag: string) => (node?.children || []).filter(c => c.tag === tag);
const textOf = (node: XmlNode | undefined, tag: string) => child(node, tag)?.text.trim() || '';

/**
 * Validate a SAF-T General Ledger XML document against structural, currency-decimal, referential,
 * and double-entry balance constraints.
 */
export function validateSaftLedgerXml(xml: string): SaftValidationResult {
  const errors: string[] = [];
  const parsed = parseStrictXml(xml);
  if (parsed.error || !parsed.root) {
    return { valid: false, errors: [parsed.error || 'Invalid XML'] };
  }
  const root = parsed.root;
  if (root.tag !== 'AuditFile') errors.push(`Root element must be <AuditFile>, got <${root.tag}>`);
  if (root.attrs.xmlns !== SAFT_NAMESPACE) {
    errors.push(`AuditFile xmlns must be "${SAFT_NAMESPACE}", got "${root.attrs.xmlns || ''}"`);
  }

  const topTags = root.children.map(c => c.tag);
  if (topTags.join(',') !== 'Header,MasterFiles,GeneralLedgerEntries') {
    errors.push(`AuditFile children must be [Header, MasterFiles, GeneralLedgerEntries] in order, got [${topTags.join(', ')}]`);
  }

  const header = child(root, 'Header');
  const currency = textOf(header, 'DefaultCurrencyCode');
  if (!CURRENCY_CODE.test(currency)) {
    errors.push(`Header/DefaultCurrencyCode must be a 3-letter ISO currency code, got "${currency}"`);
  }
  const digits = CURRENCY_CODE.test(currency) ? currencyDigits(currency) : 2;
  const amountPattern = digits === 0 ? /^\d+$/ : new RegExp(`^\\d+\\.\\d{${digits}}$`);

  if (textOf(header, 'AuditFileVersion') !== '2.00') {
    errors.push('Header/AuditFileVersion must be "2.00"');
  }
  if (!/^[A-Z]{2}$/.test(textOf(header, 'AuditFileCountry'))) {
    errors.push('Header/AuditFileCountry must be a 2-letter ISO country code');
  }
  if (!ISO_DATE.test(textOf(header, 'AuditFileDateCreated'))) {
    errors.push('Header/AuditFileDateCreated must be YYYY-MM-DD');
  }
  const company = child(header, 'Company');
  if (!textOf(company, 'Name') || !textOf(company, 'RegistrationNumber')) {
    errors.push('Header/Company requires RegistrationNumber and Name');
  }
  const selection = child(header, 'SelectionCriteria');
  if (!ISO_DATE.test(textOf(selection, 'SelectionStartDate')) || !ISO_DATE.test(textOf(selection, 'SelectionEndDate'))) {
    errors.push('Header/SelectionCriteria requires SelectionStartDate and SelectionEndDate (YYYY-MM-DD)');
  }

  const master = child(root, 'MasterFiles');
  const glAccountsNode = child(master, 'GeneralLedgerAccounts');
  const customersNode = child(master, 'Customers');
  const suppliersNode = child(master, 'Suppliers');
  if (!glAccountsNode || !customersNode || !suppliersNode) {
    errors.push('MasterFiles requires GeneralLedgerAccounts, Customers, and Suppliers');
  }

  const knownAccounts = new Set<string>();
  for (const acc of childrenOf(glAccountsNode, 'Account')) {
    const id = textOf(acc, 'AccountID');
    if (!id) errors.push('Account missing AccountID');
    else if (knownAccounts.has(id)) errors.push(`Duplicate AccountID "${id}"`);
    else knownAccounts.add(id);
    if (!textOf(acc, 'AccountDescription')) errors.push(`Account "${id}" missing AccountDescription`);
    for (const balTag of ['OpeningDebitBalance', 'OpeningCreditBalance', 'ClosingDebitBalance', 'ClosingCreditBalance']) {
      const val = textOf(acc, balTag);
      if (!amountPattern.test(val)) {
        errors.push(`Account "${id}" ${balTag} "${val}" does not match ${currency} (${digits} decimals)`);
      }
    }
  }

  const knownCustomers = new Set<string>();
  for (const c of childrenOf(customersNode, 'Customer')) {
    const id = textOf(c, 'CustomerID');
    if (!id || !textOf(c, 'CompanyName')) errors.push('Customer requires CustomerID and CompanyName');
    else knownCustomers.add(id);
  }

  const knownSuppliers = new Set<string>();
  for (const s of childrenOf(suppliersNode, 'Supplier')) {
    const id = textOf(s, 'SupplierID');
    if (!id || !textOf(s, 'CompanyName')) errors.push('Supplier requires SupplierID and CompanyName');
    else knownSuppliers.add(id);
  }

  const gl = child(root, 'GeneralLedgerEntries');
  const declaredEntries = Number(textOf(gl, 'NumberOfEntries'));
  const declaredDebitStr = textOf(gl, 'TotalDebit');
  const declaredCreditStr = textOf(gl, 'TotalCredit');
  if (!Number.isInteger(declaredEntries) || declaredEntries < 0) {
    errors.push(`Invalid NumberOfEntries "${textOf(gl, 'NumberOfEntries')}"`);
  }
  if (!amountPattern.test(declaredDebitStr)) {
    errors.push(`TotalDebit "${declaredDebitStr}" does not match ${currency} (${digits} decimals)`);
  }
  if (!amountPattern.test(declaredCreditStr)) {
    errors.push(`TotalCredit "${declaredCreditStr}" does not match ${currency} (${digits} decimals)`);
  }

  const journals = childrenOf(gl, 'Journal');
  let actualEntries = 0;
  let sumDebitMinor = 0;
  let sumCreditMinor = 0;

  for (const j of journals) {
    for (const tx of childrenOf(j, 'Transaction')) {
      actualEntries++;
      const txId = textOf(tx, 'TransactionID');
      if (!txId) errors.push('Transaction missing TransactionID');
      if (!ISO_DATE.test(textOf(tx, 'TransactionDate'))) {
        errors.push(`Transaction "${txId}" invalid TransactionDate`);
      }
      let txDebit = 0;
      let txCredit = 0;
      const lines = childrenOf(tx, 'Line');
      if (lines.length === 0) errors.push(`Transaction "${txId}" has no Line elements`);
      for (const line of lines) {
        const accId = textOf(line, 'AccountID');
        if (!knownAccounts.has(accId)) {
          errors.push(`Transaction "${txId}" references unknown AccountID "${accId}"`);
        }
        const custId = textOf(line, 'CustomerID');
        if (custId && !knownCustomers.has(custId)) {
          errors.push(`Transaction "${txId}" references unknown CustomerID "${custId}"`);
        }
        const supId = textOf(line, 'SupplierID');
        if (supId && !knownSuppliers.has(supId)) {
          errors.push(`Transaction "${txId}" references unknown SupplierID "${supId}"`);
        }
        const debitNode = child(line, 'DebitAmount');
        const creditNode = child(line, 'CreditAmount');
        if ((debitNode ? 1 : 0) + (creditNode ? 1 : 0) !== 1) {
          errors.push(`Transaction "${txId}" line must have exactly one of DebitAmount or CreditAmount`);
          continue;
        }
        const amtStr = textOf(debitNode || creditNode, 'Amount');
        if (!amountPattern.test(amtStr)) {
          errors.push(`Transaction "${txId}" line Amount "${amtStr}" does not match ${currency} (${digits} decimals)`);
          continue;
        }
        const amtMinor = parseMajorFixedToMinor(amtStr, currency);
        if (debitNode) txDebit += amtMinor;
        else txCredit += amtMinor;
      }
      if (txDebit !== txCredit) {
        errors.push(`Transaction "${txId}" does not balance (${txDebit} != ${txCredit})`);
      }
      sumDebitMinor += txDebit;
      sumCreditMinor += txCredit;
    }
  }

  if (actualEntries !== declaredEntries) {
    errors.push(`NumberOfEntries (${declaredEntries}) does not match actual Transaction count (${actualEntries})`);
  }
  if (CURRENCY_CODE.test(currency) && amountPattern.test(declaredDebitStr) && amountPattern.test(declaredCreditStr)) {
    const expectedDebit = parseMajorFixedToMinor(declaredDebitStr, currency);
    const expectedCredit = parseMajorFixedToMinor(declaredCreditStr, currency);
    if (expectedDebit !== sumDebitMinor) {
      errors.push(`TotalDebit (${declaredDebitStr}) does not match sum of DebitAmount lines (${formatMinorFixed(sumDebitMinor, currency)})`);
    }
    if (expectedCredit !== sumCreditMinor) {
      errors.push(`TotalCredit (${declaredCreditStr}) does not match sum of CreditAmount lines (${formatMinorFixed(sumCreditMinor, currency)})`);
    }
    if (expectedDebit !== expectedCredit) {
      errors.push(`TotalDebit (${declaredDebitStr}) does not equal TotalCredit (${declaredCreditStr})`);
    }
  }

  return { valid: errors.length === 0, errors };
}

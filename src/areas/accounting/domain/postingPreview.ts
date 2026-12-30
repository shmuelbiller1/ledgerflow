/**
 * F-15: one shape for "the exact lines a save would post", shown by command previews, rule test
 * runs, the import check and a connected app's try-out. It is built from the same prepared
 * transactions the save path uses, so amounts, tax, rates and rounding agree to the cent.
 */
export type PreviewOutcomeKind =
  | 'draft'
  | 'held_for_approval'
  | 'number'
  | 'health_warning'
  | 'waiting_drafts'
  | 'stock'
  | 'posting'
  | 'other';

export interface PreviewOutcome {
  kind: PreviewOutcomeKind;
  /** The sentence a person reads. Screens may replace it with a translated sentence by `kind`. */
  message: string;
  status?: string;
  number?: string;
  count?: number;
  code?: string;
}

export interface PreviewPostingLine {
  accountId: string;
  accountName?: string;
  accountCode?: string;
  /** Positive for a debit, negative for a credit (the ledger sign). */
  amountCents: number;
  debitCents: number;
  creditCents: number;
  currency: string;
  date: string;
  company?: string;
  /** Every label axis the line carries: axis id to value code. */
  labels?: Record<string, string>;
  /** A short readable form of `labels`, for screens and the connector. */
  labelText?: string;
  party?: { id?: string; name?: string; type?: string };
  partyId?: string;
  partyName?: string;
  memo?: string;
  description?: string;
  exchangeRate?: number;
  baseAmountCents?: number;
  taxAmountCents?: number;
  taxCodeId?: string;
}

export interface PreviewPosting {
  date: string;
  currency: string;
  lines: PreviewPostingLine[];
  debitTotalCents: number;
  creditTotalCents: number;
  totalCents: number;
  balanced: boolean;
  imbalanceCents: number;
  /** Why the lines do not balance, or why nothing posts yet. */
  problems: string[];
  /** False while the save would leave the entry waiting as a draft or for approval. */
  wouldPost: boolean;
  /** True when these lines are held and do not move a balance yet. */
  waitingForReview: boolean;
  status?: string;
}

export interface PreviewPostingFacts {
  accounts?: Array<Record<string, unknown>>;
  dimensions?: Array<Record<string, unknown>>;
  parties?: Record<string, { name?: string; type?: string }>;
  workspace?: Record<string, unknown>;
  /** A document status that holds its ledger lines until approval. */
  heldStatus?: string;
  /** Fallback date when a prepared transaction has none. */
  date?: string;
  currency?: string;
}

const WAITING_STATUSES = new Set(['draft', 'pending', 'pending_approval', 'awaiting_approval', 'submitted', 'held']);
export const isWaitingStatus = (status: unknown): boolean => WAITING_STATUSES.has(String(status || '').toLowerCase());

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function amountOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0;
}

function labelsOf(value: unknown): Record<string, string> | undefined {
  const source = record(value);
  if (!source) return undefined;
  const labels: Record<string, string> = {};
  for (const [key, entry] of Object.entries(source)) {
    if (typeof entry === 'string' && entry.trim()) labels[key] = entry;
  }
  return Object.keys(labels).length ? labels : undefined;
}

function companyOf(labels: Record<string, string> | undefined, dimensions: Array<Record<string, unknown>> | undefined): string | undefined {
  if (!labels) return undefined;
  for (const axis of dimensions || []) {
    if (axis.role === 'entity' && typeof axis.id === 'string' && labels[axis.id]) return labels[axis.id];
  }
  for (const key of ['company', 'world', 'entity', 'branch']) if (labels[key]) return labels[key];
  return undefined;
}

function partyOf(tx: Record<string, unknown>, line: Record<string, unknown>, facts: PreviewPostingFacts): { id?: string; name?: string; type?: string } | undefined {
  const explicit = record(line.party) || record(tx.party);
  if (explicit) {
    const id = text(explicit.id) || text(explicit.contactId);
    const known = id ? facts.parties?.[id] : undefined;
    return { ...(id ? { id } : {}), ...(text(explicit.name) || known?.name ? { name: text(explicit.name) || known?.name } : {}), ...(text(explicit.type) || known?.type ? { type: text(explicit.type) || known?.type } : {}) };
  }
  const pairs: Array<[string, string, string]> = [
    ['customerId', 'customerName', 'customer'],
    ['vendorId', 'vendorName', 'vendor'],
    ['contactId', 'contactName', 'contact'],
    ['partyId', 'partyName', 'party'],
    ['supplierId', 'supplierName', 'vendor'],
  ];
  for (const [idKey, nameKey, type] of pairs) {
    const id = text(tx[idKey]) || text(line[idKey]);
    const name = text(tx[nameKey]) || text(line[nameKey]);
    if (!id && !name) continue;
    const known = id ? facts.parties?.[id] : undefined;
    return { ...(id ? { id } : {}), ...(name || known?.name ? { name: name || known?.name } : {}), type: known?.type || type };
  }
  return undefined;
}

function lineText(line: PreviewPostingLine): string {
  const money = `${line.debitCents > 0 ? 'Debit' : 'Credit'} ${line.currency} ${(Math.abs(line.amountCents) / 100).toFixed(2)}`;
  const account = `${line.accountCode ? `${line.accountCode} ` : ''}${line.accountName || line.accountId}`;
  return [
    line.date,
    money,
    account,
    line.company ? `company ${line.company}` : '',
    line.party?.name ? `party ${line.party.name}` : '',
    line.memo ? `memo ${line.memo}` : '',
    line.labelText ? `labels ${line.labelText}` : '',
  ].filter(Boolean).join(' · ');
}

function labelTextOf(labels: Record<string, string> | undefined): string | undefined {
  if (!labels) return undefined;
  const entries = Object.entries(labels);
  return entries.length ? entries.map(([axis, value]) => `${axis}=${value}`).join(', ') : undefined;
}

/** Builds the structured posting preview from ledger entries that the save path prepared. */
export function buildPreviewPosting(
  transactions: unknown[],
  facts: PreviewPostingFacts = {},
): PreviewPosting | undefined {
  const entries = transactions.map(record).filter((tx): tx is Record<string, unknown> => Boolean(tx));
  if (!entries.length) {
    if (!facts.heldStatus) return undefined;
    const currency = text(facts.currency) || text(facts.workspace?.currency) || 'USD';
    return {
      date: facts.date || '', currency, lines: [], debitTotalCents: 0, creditTotalCents: 0, totalCents: 0,
      balanced: true, imbalanceCents: 0,
      problems: [`Saved as ${facts.heldStatus} — no ledger lines are posted until it is issued or approved.`],
      wouldPost: false, waitingForReview: true, status: facts.heldStatus,
    };
  }
  const accounts = new Map((facts.accounts || []).map(account => [String(account.id || ''), account]));
  const workspaceCurrency = text(facts.currency) || text(facts.workspace?.currency) || 'USD';
  const lines: PreviewPostingLine[] = [];
  let waitingForReview = false;
  let date = '';
  let currency = workspaceCurrency;
  for (const tx of entries) {
    const txDate = text(tx.date)?.slice(0, 10) || facts.date || '';
    if (!date) date = txDate;
    const txCurrency = text(tx.currency) || workspaceCurrency;
    if (!currency) currency = txCurrency;
    const waiting = isWaitingStatus(facts.heldStatus || tx.status);
    if (waiting) waitingForReview = true;
    const txLabels = labelsOf(tx.dimensions || tx.labels);
    const txParty = partyOf(tx, {}, facts);
    const txMemo = text(tx.memo) || text(tx.description);
    for (const rawLine of Array.isArray(tx.lines) ? tx.lines : []) {
      const line = record(rawLine);
      if (!line) continue;
      const accountId = text(line.accountId) || '';
      const account = accounts.get(accountId);
      const amountCents = amountOf(line.amountCents);
      const labels = labelsOf(line.dimensions || line.labels) || txLabels;
      const party = partyOf(tx, line, facts) || txParty;
      const company = companyOf(labels, facts.dimensions);
      lines.push({
        accountId,
        ...(text(line.accountName) || text(account?.name) ? { accountName: text(line.accountName) || text(account?.name) } : {}),
        ...(text(line.accountCode) || text(account?.code) ? { accountCode: text(line.accountCode) || text(account?.code) } : {}),
        amountCents,
        debitCents: Math.max(amountCents, 0),
        creditCents: Math.max(-amountCents, 0),
        currency: txCurrency,
        date: txDate,
        ...(company ? { company } : {}),
        ...(labels ? { labels } : {}),
        ...(labelTextOf(labels) ? { labelText: labelTextOf(labels) } : {}),
        ...(party ? { party } : {}),
        ...(party?.id ? { partyId: party.id } : {}),
        ...(party?.name ? { partyName: party.name } : {}),
        ...(text(line.description) || txMemo ? { memo: text(line.description) || txMemo } : {}),
        ...(text(line.description) || txMemo ? { description: text(line.description) || txMemo } : {}),
        ...(typeof line.exchangeRate === 'number' ? { exchangeRate: line.exchangeRate } : typeof tx.exchangeRate === 'number' ? { exchangeRate: tx.exchangeRate } : {}),
        ...(typeof line.baseAmountCents === 'number' ? { baseAmountCents: line.baseAmountCents } : {}),
        ...(typeof line.taxAmountCents === 'number' ? { taxAmountCents: line.taxAmountCents } : {}),
        ...(text(line.taxCodeId) ? { taxCodeId: text(line.taxCodeId) } : {}),
      });
    }
  }
  const debitTotalCents = lines.reduce((sum, line) => sum + line.debitCents, 0);
  const creditTotalCents = lines.reduce((sum, line) => sum + line.creditCents, 0);
  const imbalanceCents = debitTotalCents - creditTotalCents;
  const balanced = imbalanceCents === 0;
  const problems = balanced ? [] : [
    `Debits ${currency} ${(debitTotalCents / 100).toFixed(2)} do not equal credits ${currency} ${(creditTotalCents / 100).toFixed(2)}; they differ by ${(Math.abs(imbalanceCents) / 100).toFixed(2)}.`,
  ];
  const status = facts.heldStatus || entries.map(tx => text(tx.status)).find(Boolean);
  if (!balanced) problems.push('The save would be refused because the entry does not balance.');
  if (!lines.length && !waitingForReview) problems.push('The save would post no ledger lines.');
  return {
    date,
    currency,
    lines,
    debitTotalCents,
    creditTotalCents,
    totalCents: debitTotalCents,
    balanced,
    imbalanceCents,
    problems,
    wouldPost: !waitingForReview && balanced && lines.length > 0,
    waitingForReview,
    ...(status ? { status } : {}),
  };
}

/** Sentences for what else a save would do, apart from posting lines. */
export function postingOutcomes(posting: PreviewPosting | undefined, extra: PreviewOutcome[] = []): PreviewOutcome[] {
  const outcomes: PreviewOutcome[] = [];
  if (posting?.status && isWaitingStatus(posting.status)) {
    const approval = /approval|pending/.test(posting.status);
    outcomes.push(approval ? {
      kind: 'held_for_approval', status: posting.status,
      message: `Held for approval as ${posting.status} — it is waiting for review and does not post to the books yet.`,
    } : {
      kind: 'draft', status: posting.status,
      message: `Saved as ${posting.status} — it is waiting for review and does not post to the books yet.`,
    });
  }
  outcomes.push(...extra);
  return outcomes;
}

export function postingPreviewLines(posting: PreviewPosting | undefined): string[] {
  if (!posting) return [];
  const lines = posting.lines.map(lineText);
  if (lines.length) {
    lines.push(`${posting.balanced ? 'Balanced' : 'Does not balance'}: debit ${posting.currency} ${(posting.debitTotalCents / 100).toFixed(2)}, credit ${posting.currency} ${(posting.creditTotalCents / 100).toFixed(2)}`);
  }
  lines.push(...posting.problems);
  return lines;
}

export const previewOutcomeLine = (outcome: PreviewOutcome): string => outcome.message;

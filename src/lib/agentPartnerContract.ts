/**
 * Section E (#1470): the one shared contract for an external assistant ("partner") connected to a
 * workspace. The server validates against these values, the settings UI reads the same operations
 * and limits, and scripts/generate-commands.ts publishes the filtered partner contract, fixtures
 * and sample client from here. This file is browser-safe: no Node imports and no server state.
 */

import type { PreviewOutcome, PreviewPosting } from '../areas/accounting/domain/postingPreview';

export const PARTNER_CONTRACT_VERSION = '1.3';
export const PARTNER_SUPPORTED_CONTRACT_VERSIONS = ['1.0', '1.1', '1.2', '1.3'] as const;
export const PARTNER_TOKEN_PREFIX = 'lfp_';
/** A connection key: for an app that asks for a key or "bearer token" and cannot open our sign-in page. */
export const PARTNER_KEY_PREFIX = 'lfk_';
export const PARTNER_API_BASE = '/api/v1/agent/v1';
export const PARTNER_MCP_ENDPOINT = `${PARTNER_API_BASE}/mcp`;
export const PARTNER_OAUTH_AUTHORIZE_PATH = '/oauth/authorize';
export const PARTNER_OAUTH_REGISTER_ENDPOINT = `${PARTNER_API_BASE}/oauth/register`;
export const PARTNER_OAUTH_CLIENT_INFO_ENDPOINT = `${PARTNER_API_BASE}/oauth/client`;
export const PARTNER_OAUTH_AUTHORIZE_ENDPOINT = `${PARTNER_API_BASE}/oauth/authorize`;
export const PARTNER_PROTECTED_RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';
export const PARTNER_AUTHORIZATION_SERVER_METADATA_PATH = '/.well-known/oauth-authorization-server';
export const PARTNER_TOKEN_TTL_SECONDS = 15 * 60;
export const PARTNER_REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
export const PARTNER_CODE_TTL_SECONDS = 10 * 60;
export const PARTNER_GRANT_DEFAULT_DAYS = 30;
export const PARTNER_GRANT_MAX_DAYS = 90;
export const PARTNER_POLICY_VERSION = 'partner-policy-v1';

export const PARTNER_AUDIENCE = 'ledgerflow-agent-api';
export const PARTNER_ISSUER = 'ledgerflow';

/** Operations a grant can allow. Nothing here approves, posts, pays or deletes. */
export const PARTNER_OPERATIONS = [
  { name: 'capabilities.read', version: 1, method: 'GET', path: '/capabilities', write: false, description: 'Read the allowed operations, fields, limits and permitted reports.' },
  { name: 'reports.read', version: 1, method: 'GET', path: '/reports/{report}', write: false, description: 'Read one permitted scoped financial report for a period or date.' },
  { name: 'books.read', version: 1, method: 'POST', path: '/books/{read}', write: false, description: 'Read entries, invoices, bills, customers, vendors, bank lines, other records and reports with detail. Tax numbers and full bank numbers stay hidden.' },
  { name: 'evidence.submit', version: 1, method: 'POST', path: '/evidence', write: true, description: 'Submit one structured piece of evidence under the grant’s allowed source.' },
  { name: 'bills.propose', version: 1, method: 'POST', path: '/proposals/bill', write: true, description: 'Draft one draft bill proposal in the person’s review sandbox. Never accepts or posts it.' },
  { name: 'drafts.prepare', version: 1, method: 'POST', path: '/drafts', write: true, description: 'Find an action and prepare up to 50 of them. A person accepts, changes or drops each one; when the owner turned on recording alone for this connection, work inside the owner’s limits is recorded at once and the rest waits as a draft.' },
  { name: 'drafts.record', version: 1, method: 'POST', path: '/drafts/{draftId}/record', write: true, description: 'Record work this grant prepared, in two steps: prepare, then record that same work by its number. Only when the owner turned on recording what you approve in this app, inside the owner’s limits, and marked through the connection. If anything changed in between it is refused and shown again.' },
  { name: 'setup.prepare', version: 1, method: 'POST', path: '/setup', write: true, description: 'Read what books are set up and what is missing, get the one setup instruction text, check and try a setup plan, and leave it for an owner or accountant to approve. A waiting plan carries the person’s answers back to the same connection, and a revised plan sent with pendingId replaces that same setup. Never saves by itself: setup always waits for a person’s yes.' },
  { name: 'work.request', version: 1, method: 'POST', path: '/work-requests', write: true, description: 'Ask the consenting person to review evidence or prepare a draft bill; never decides it.' },
  { name: 'support.report', version: 1, method: 'POST', path: '/support-reports', write: true, description: 'Tell support that something is wrong, missing or unclear. Opens a support ticket the person can see; changes nothing in the books.' },
  { name: 'status.read', version: 1, method: 'GET', path: '/status', write: false, description: 'Read the status of the grant’s own evidence, work requests and proposal links.' },
  { name: 'files.upload', version: 1, method: 'POST', path: '/files/uploads', write: true, description: 'Ask for a one-time place to send a real file (PDF, photo, CSV or Excel, up to 4.4 MB) into the books; the place works once, for a few minutes, for this connection and these books only. The server never fetches a URL.' },
  { name: 'bank.import', version: 1, method: 'POST', path: '/bank-import', write: true, description: 'Import a handed-in bank statement file through the existing bank import and its check for lines already in the books.' },
] as const;

/** What a connection keeps about its owner's choice of abilities (agentPermissions.ts). */
export interface PartnerAbilityChoices {
  /** what its owner had to choose from last time; missing on connections from before 25 Dec 2026 */
  seenOperations?: PartnerOperation[];
  /** the owner lets safe new abilities switch on by themselves */
  addSafe?: boolean;
  /** new abilities the owner was told about already */
  toldOperations?: PartnerOperation[];
}

export type PartnerOperation = typeof PARTNER_OPERATIONS[number]['name'];
export const PARTNER_OPERATION_NAMES = PARTNER_OPERATIONS.map(operation => operation.name) as PartnerOperation[];
/** Default consent is a minimal read subset. Evidence submission, drafting and work requests need explicit consent. */
export const PARTNER_DEFAULT_OPERATIONS: readonly PartnerOperation[] = ['capabilities.read', 'reports.read', 'status.read'];
/** A key is kept by another company's app, with no sign-in behind it: recording by itself is never for it. */
export const PARTNER_KEY_OPERATIONS: readonly PartnerOperation[] = PARTNER_OPERATION_NAMES.filter(name => name !== 'drafts.record');
export const PARTNER_KEYS_PER_WORKSPACE = 20;
/** Every connected app may see what it is allowed to do and how its own work stands. */
export const PARTNER_ALWAYS_OPERATIONS: readonly PartnerOperation[] = ['capabilities.read', 'status.read'];
/** Adds what the asked operations cannot work without, in the usual order. */
export function withNeededOperations(operations: readonly PartnerOperation[]): PartnerOperation[] {
  const all = new Set<PartnerOperation>([...operations, ...PARTNER_ALWAYS_OPERATIONS]);
  if (all.has('bills.propose')) all.add('evidence.submit');
  return PARTNER_OPERATION_NAMES.filter(name => all.has(name));
}
/**
 * What the consent page may offer an app that registered with a list of its own. Reporting a problem is always offered: an app
 * that registered before it existed would else never show the box. It starts ticked, as for every
 * app, the person can untick it, and it changes nothing in the books.
 */
export const offeredOperations = (registered: readonly PartnerOperation[] | undefined): PartnerOperation[] =>
  registered?.length ? withNeededOperations([...registered, 'support.report']) : [...PARTNER_OPERATION_NAMES];
export const PARTNER_EXPLICIT_OPERATIONS: readonly PartnerOperation[] = ['books.read', 'evidence.submit', 'bills.propose', 'drafts.prepare', 'drafts.record', 'setup.prepare', 'work.request', 'support.report', 'files.upload', 'bank.import'];
/**
 * How a new ability reaches an app that is connected already (owner, 25 Dec 2026). `safe` changes nothing in the books and
 * shows nothing new of them: it is added by itself where the owner chose so. Everything else `asks`: it stays off, the owner
 * is told once, and allows it or not in Settings. An operation added later must be put here, or this does not compile.
 */
export const PARTNER_OPERATION_RISK: Readonly<Record<PartnerOperation, 'safe' | 'asks'>> = {
  'capabilities.read': 'safe', 'status.read': 'safe', 'support.report': 'safe',
  'reports.read': 'asks', 'books.read': 'asks', 'evidence.submit': 'asks', 'bills.propose': 'asks',
  'drafts.prepare': 'asks', 'drafts.record': 'asks', 'setup.prepare': 'asks', 'work.request': 'asks',
  'files.upload': 'asks', 'bank.import': 'asks',
};
/** The list every connection was made with before connections remembered what their owner had seen. */
const SEEN_BEFORE: readonly PartnerOperation[] = ['capabilities.read', 'reports.read', 'books.read', 'evidence.submit', 'bills.propose',
  'drafts.prepare', 'drafts.record', 'work.request', 'status.read'];
/** What came after the owner last chose for this app, and it does not have. A key never gets what a key may not have. */
export function newOperationsFor(app: { operations: readonly PartnerOperation[]; seenOperations?: readonly PartnerOperation[]; oauthFlow: string }): PartnerOperation[] {
  const seen = app.seenOperations ?? SEEN_BEFORE;
  return (app.oauthFlow === 'connection_key' ? PARTNER_KEY_OPERATIONS : PARTNER_OPERATION_NAMES).filter(name => !seen.includes(name) && !app.operations.includes(name));
}
/** The Allow page ticks these at first. The person sees each one and can take it out. */
export const PARTNER_TICKED_OPERATIONS: readonly PartnerOperation[] = ['capabilities.read', 'reports.read', 'support.report', 'status.read'];
export const PARTNER_REPORTS_PER_DAY = 10;
/** OR-7: jobs an app has not finished, and how many finished ones the person still sees. */
export const PARTNER_RUNS_UNFINISHED = 3;
export const PARTNER_RUNS_FINISHED_KEPT = 5;
export interface PartnerRun {
  run: string; revision: number; title: string; state: 'working' | 'finished' | 'dropped';
  steps: Array<{ id: string; title: string; done?: true; result?: string }>;
  position?: string; startedAt: string; updatedAt: string;
}
export interface PartnerRunSaved { saved: PartnerRun; created: boolean }
/** What the person sees of a job, as the app tells it. */
export interface PartnerRunProgress { run: string; title: string; state: PartnerRun['state']; done: number; steps: number; updatedAt: string }
export interface PartnerSupportReportView { reportId: string; created: boolean; message: string }

/** `drafts.prepare` can be kept to some kinds of work. A connection without a choice may prepare all of them. */
export const PARTNER_WORK_KINDS = ['sales', 'purchases', 'payments', 'bank', 'entries', 'stock', 'projects', 'details'] as const;
export type PartnerWorkKind = typeof PARTNER_WORK_KINDS[number];

export const PARTNER_MCP_TOOL_NAMES = [
  'ledgerflow_capabilities', 'ledgerflow_report_profit_and_loss', 'ledgerflow_report_balance_sheet',
  'ledgerflow_report_trial_balance', 'ledgerflow_report_cash_flow',
  'ledgerflow_list_records', 'ledgerflow_get_record', 'ledgerflow_search_records', 'ledgerflow_read_report',
  'ledgerflow_explain_figure', 'ledgerflow_compare_periods', 'ledgerflow_trace_document', 'ledgerflow_check_the_books', 'ledgerflow_cash_forecast', 'ledgerflow_bank_line_suggestions',
  'ledgerflow_submit_evidence', 'ledgerflow_propose_bill', 'ledgerflow_find_action', 'ledgerflow_prepare', 'ledgerflow_daily_round', 'ledgerflow_record', 'ledgerflow_ask', 'ledgerflow_request_work', 'ledgerflow_report_problem', 'ledgerflow_list_status', 'ledgerflow_get_status', 'ledgerflow_save_progress',
  'ledgerflow_setup_read', 'ledgerflow_setup_prepare',
  'ledgerflow_file_upload_place', 'ledgerflow_import_bank_statement',
] as const;

export const PARTNER_PROHIBITED_OPERATIONS = [
  'accept', 'approve', 'reject', 'post', 'publish', 'send', 'pay', 'delete', 'void', 'close-period',
  'invite-member', 'change-role', 'change-bank', 'accept-sandbox', 'apply-proposal',
] as const;

export const PARTNER_REPORTS = [
  {
    name: 'profit-and-loss', version: 1, parameters: ['startDate', 'endDate', 'basis'],
    fields: ['totals', 'income', 'expense', 'cogs', 'netIncome'], amountUnit: 'minor-units-of-workspace-currency',
  },
  {
    name: 'balance-sheet', version: 1, parameters: ['endDate', 'asOfDate', 'basis'],
    fields: ['totals', 'assets', 'liabilities', 'equity'], amountUnit: 'minor-units-of-workspace-currency',
  },
  {
    name: 'trial-balance', version: 1, parameters: ['asOfDate', 'endDate'],
    fields: ['totals', 'accounts'], amountUnit: 'minor-units-of-workspace-currency',
  },
  {
    name: 'cash-flow', version: 1, parameters: ['startDate', 'endDate'],
    fields: ['totals', 'operating', 'investing', 'financing'], amountUnit: 'minor-units-of-workspace-currency',
  },
] as const;
export type PartnerReportName = typeof PARTNER_REPORTS[number]['name'];
export const PARTNER_REPORT_NAMES = PARTNER_REPORTS.map(report => report.name) as PartnerReportName[];
export const PARTNER_REPORT_FIELDS = [
  'totals', 'income', 'expense', 'cogs', 'netIncome', 'assets', 'liabilities', 'equity', 'accounts',
  'operating', 'investing', 'financing',
] as const;
export type PartnerReportField = typeof PARTNER_REPORT_FIELDS[number];
export const PARTNER_DEFAULT_FIELDS: readonly PartnerReportField[] = ['totals'];

/** What `books.read` can read (docs/PLAN.md §21). People on the payroll are not here: their records are personal. */
export const PARTNER_COLLECTIONS = [
  'autoRules', 'bankLines', 'bills', 'budgets', 'chartAccounts', 'creditNotes', 'customers', 'deals', 'dimensionNodes', 'documents', 'estimates',
  'fixedAssets', 'inventory', 'invoices', 'journalEntries', 'leads', 'loans', 'paymentAllocations', 'payments', 'periods', 'projects',
  'purchaseOrders', 'reconciliations', 'recordStages', 'recurring', 'stockMoves', 'taxRates', 'timeEntries', 'transactions', 'vendorCredits', 'vendors',
] as const;
export type PartnerCollection = typeof PARTNER_COLLECTIONS[number];
/** Short lists the owner keeps with the books' settings; they can be listed and opened, not filtered. */
export const PARTNER_SAVED_LISTS = ['allocationRules', 'customerGroups', 'paymentTypes', 'priceLists'] as const;
export type PartnerSavedList = typeof PARTNER_SAVED_LISTS[number];
/** The registered reports `books.read` can run, with every row. */
export const PARTNER_BOOK_REPORTS = [
  'books-overview',
  'profit-and-loss', 'balance-sheet', 'trial-balance', 'cash-flow-statement', 'general-ledger', 'ar-aging-summary', 'ap-aging-summary', 'open-invoices', 'open-bills',
  'sales-by-customer', 'sales-by-product', 'expenses-by-vendor', 'payment-ledger', 'budget-vs-actual', 'inventory-valuation', 'tax-summary', 'month-end-checklist',
  'profitability', 'depreciation-ledger', 'vendor-1099-readiness', 'vendor-withholding', 'contact-statement',
  'by-label', 'balance-sheet-by-label',
] as const;
/** The two above that split the books by one label; they are reports of their own, not of the registry. */
export const PARTNER_SIDE_BY_SIDE_REPORTS = ['by-label', 'balance-sheet-by-label'] as const;
export const isSideBySideReport = (report: unknown): report is typeof PARTNER_SIDE_BY_SIDE_REPORTS[number] => (PARTNER_SIDE_BY_SIDE_REPORTS as readonly unknown[]).includes(report);
/** Where the server finds a report `books.read` may run. */
export const partnerBookReportPath = (report: string): string => (isSideBySideReport(report) ? report : report === 'contact-statement' ? 'statement' : `registry/${report}`);
export interface PartnerBookReport { name: typeof PARTNER_BOOK_REPORTS[number]; parameters: string[] }
export const PARTNER_BOOK_READS = ['list', 'get', 'search', 'report'] as const;
export type PartnerBookRead = typeof PARTNER_BOOK_READS[number];
/** One answer holds at most this many report rows; the rest is asked for with a shorter period. */
export const PARTNER_REPORT_ROWS_MAX = 1000;

/** Allowed evidence source labels. A source is a label only; the server never fetches a partner URL. */
export const PARTNER_SOURCES_DEFAULT: readonly string[] = ['partner-upload'];
export const PARTNER_SOURCE_PATTERN = /^[a-z][a-z0-9-]{1,39}$/;

export const PARTNER_BUDGET = {
  requestsPerDay: { default: 500, min: 1, max: 10_000 },
  evidencePerDay: { default: 50, min: 0, max: 500 },
  proposalsPerDay: { default: 20, min: 0, max: 200 },
} as const;
export type PartnerBudget = { requestsPerDay: number; evidencePerDay: number; proposalsPerDay: number };
export const PARTNER_DEFAULT_BUDGET: PartnerBudget = {
  requestsPerDay: PARTNER_BUDGET.requestsPerDay.default,
  evidencePerDay: PARTNER_BUDGET.evidencePerDay.default,
  proposalsPerDay: PARTNER_BUDGET.proposalsPerDay.default,
};

export const PARTNER_PAGE_SIZE_DEFAULT = 20;
export const PARTNER_PAGE_SIZE_MAX = 50;
export const PARTNER_EVIDENCE_RETENTION_DAYS = 90;
export const PARTNER_RATE_LIMIT_DEFAULT_PER_MINUTE = 120;
/** A place a connected app sends one real file to: it works once, for a few minutes. */
export const PARTNER_FILE_UPLOAD_TTL_SECONDS = 5 * 60;
export const PARTNER_FILE_UPLOAD_MAX_BYTES = 4_613_734;
export const PARTNER_FILE_UPLOAD_ACTIVE_MAX = 10;
export const PARTNER_MAX_WORK_REQUESTS = 100;
/** E17: an app asks its questions together. All of them are one status row with this id. */
export const PARTNER_QUESTIONS_ID = 'questions';
export const PARTNER_QUESTIONS_PER_CALL = 20;
export const PARTNER_OPEN_QUESTIONS_MAX = 50;
/** The most answers one request may hold; the page sends more in parts. */
export const PARTNER_ANSWERS_PER_CALL = 100;
export const PARTNER_HANDOFF_CLAIM_TTL_SECONDS = 15 * 60;

export const AGENT_PARTNER_ERROR_HEADER = 'X-Correlation-Id';
export const AGENT_PARTNER_VERSION_HEADER = 'X-Agent-Contract-Version';

export const PARTNER_ERROR_CODES = [
  'AGENT_CREDENTIAL_REQUIRED', 'AGENT_TOKEN_INVALID', 'AGENT_GRANT_NOT_FOUND', 'AGENT_GRANT_REVOKED',
  'AGENT_GRANT_EXPIRED', 'AGENT_GRANT_MISMATCH', 'INVALID_GRANT', 'INVALID_CODE_VERIFIER', 'UNSUPPORTED_VERSION', 'OPERATION_NOT_GRANTED',
  'PLAN_OPERATION_NOT_AVAILABLE', 'REPORT_NOT_GRANTED', 'INVALID_INPUT', 'INVALID_CURSOR', 'IDEMPOTENCY_CONFLICT', 'EVIDENCE_CONFLICT', 'GRANT_BUDGET_EXCEEDED',
  'RATE_LIMITED', 'ROLE_REQUIRED', 'TWO_STEP_REQUIRED', 'ACCOUNT_NOT_FOUND', 'EVIDENCE_NOT_FOUND',
  'EVIDENCE_INCOMPLETE', 'EVIDENCE_ALREADY_PROPOSED', 'PROPOSAL_IN_PROGRESS', 'WORK_REQUEST_LIMIT', 'HANDOFF_ACTIVE',
  'HANDOFF_NOT_FOUND', 'HANDOFF_EXPIRED', 'HANDOFF_CLAIM_REQUIRED', 'HANDOFF_ALREADY_DECIDED',
  'PERSON_ONLY', 'ASSISTANT_WORLD_SCOPE', 'FORBIDDEN', 'NOT_FOUND', 'DRAFT_CHANGED', 'RECORDING_NOT_ENABLED', 'AUTOMATION_STOPPED', 'OUTSIDE_LIMITS', 'CURRENCY_REQUIRED',
  'INTERNAL_ERROR', 'METHOD_NOT_ALLOWED', 'MCP_UNSUPPORTED_VERSION', 'MCP_METHOD_NOT_FOUND',
] as const;

export const PARTNER_ERROR_ENVELOPE = {
  shape: '{ "status": "error", "code": string, "message": string, "retryable": boolean, "correlationId": string, "details"?: unknown }',
  headers: { correlation: AGENT_PARTNER_ERROR_HEADER, version: AGENT_PARTNER_VERSION_HEADER },
  retry: 'Honor Retry-After on 429. Retry 5xx and network failures with the same Idempotency-Key. Never retry a 4xx refusal without changing the request.',
  pagination: 'Opaque nextCursor from GET /status; pass it as ?cursor=. It is bound to the grant and stops working on revocation.',
  idempotency: 'Send Idempotency-Key on evidence, bill proposal and work request requests. The same key and same input returns the first result; the same key with different input returns 409 IDEMPOTENCY_CONFLICT; the same source id with different content returns 409 EVIDENCE_CONFLICT.',
} as const;

export interface PartnerSchedule {
  id: string;
  workRequestId: string;
  kind: 'review_evidence' | 'draft_bill';
  frequency: 'daily' | 'weekly' | 'monthly';
  timeUtc: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastRunAt: string | null;
  nextRunAt: string;
}

export interface PartnerWorkRequestView {
  id: string;
  kind: 'review_evidence' | 'draft_bill';
  status: 'requested' | 'in_progress' | 'awaiting_person_review' | 'completed' | 'cancelled' | 'failed';
  evidenceId: string;
  proposalId?: string;
  sandboxId?: string;
  reviewUrl?: string;
  note?: string;
  scheduleId?: string;
  /** What the evidence says. Only in the owner's own settings, never in an answer to the app. */
  about?: { vendorName: string; invoiceNumber?: string; date: string; amountCents: number; currency: string };
  createdAt: string;
  updatedAt: string;
}

/** One open place on the connection's grant; used or expired places are dropped. */
export interface PartnerFileUploadPlace {
  id: string;
  workspaceId: string;
  grantId: string;
  name?: string;
  mimeType?: string;
  createdAt: string;
  expiresAt: string;
  usedAt?: string;
}

export interface PartnerGrantPublic {
  id: string;
  clientId: string;
  clientName: string;
  clientVersion?: string;
  personId: string;
  workspaceId: string;
  operations: PartnerOperation[];
  /** the kinds of work it may prepare; missing = all */
  work?: PartnerWorkKind[];
  /** abilities that exist since the owner last chose, for the owner to allow or not */
  newOperations?: PartnerOperation[];
  /** safe new abilities switch on by themselves */
  addSafe?: boolean;
  fields: PartnerReportField[];
  sources: string[];
  purpose: string;
  budget: PartnerBudget;
  runs: PartnerRunProgress[];
  status: 'active' | 'revoked' | 'expired';
  policyVersion: string;
  oauthFlow: 'authorization_code_pkce' | 'authorization_code' | 'connection_key';
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
  lastAccessAt: string | null;
  lastError?: { code: string; message: string; at: string } | null;
  usage: { day: string; requests: number; evidence: number; proposals: number };
  schedules: PartnerSchedule[];
  workRequests: PartnerWorkRequestView[];
  /** E14/E16: off unless the owner turned them on with an amount; missing on old rows */
  recording?: PartnerRecordingView;
  tokenVersion: number;
}

export interface PartnerEvidenceInput {
  source: string;
  sourceRef: {
    externalId: string;
    version?: string;
    contentHash?: string;
    /** A stable subdocument identity when one file holds more than one bill (for example an invoice and a credit). */
    subdocumentId?: string;
    /** A file number from files.upload, naming the real file of this evidence in these books. */
    fileNumber?: string;
  };
  /** A file number from files.upload for the main file, instead of naming it in sourceRef. */
  fileNumber?: string;
  /** Other files of the same bill (a second page, a delivery note), so that none of them becomes a bill of its own. */
  moreFiles?: Array<{ externalId: string; version?: string; contentHash?: string; fileNumber?: string }>;
  vendorName: string;
  invoiceNumber?: string;
  date: string;
  dueDate?: string;
  amountCents: number;
  currency: string;
  memo?: string;
  /** The expense or cost-of-goods account the person should review; never posted automatically. */
  accountId?: string;
}

export interface PartnerBillProposalInput {
  evidenceId: string;
  accountId: string;
}

export interface PartnerDraftStep {
  stepId: string;
  action: string;
  title: string;
  lines: string[];
  /** F-15: the exact posting lines a confirmation would save, with date, account code, side, amount, currency, labels, party and memo. */
  posting?: PreviewPosting;
  /** F-15: what else confirming would change (held/draft, approval, number, health warning). */
  outcomes?: PreviewOutcome[];
  /** `closed_month`: kept as a question for the owner, who alone can open the month; `reason` says which. */
  status: string;
  reason?: string;
  /** a person changed what was sent before deciding */
  changedByPerson?: true;
  /** What these books learned from the people who keep them, where this step chose something else. A suggestion, never a permission. */
  suggestions?: Array<{ field: string; value: string; name: string; from: 'from your earlier choice' | 'from your rule'; cases: number }>;
}

/** The owner's switch for recording alone or through the app, with the amount above which LedgerFlow always asks and an optional day total. */
export interface PartnerRecordingSwitch {
  enabled?: boolean;
  byUid?: string;
  at?: string;
  askAboveCents?: number;
  /** optional second limit: everything this connection records in one day, in the books' currency */
  askAbovePerDayCents?: number;
  currency?: string;
}
export interface PartnerRecordingView {
  recordAlone: PartnerRecordingSwitch | null;
  throughApp: PartnerRecordingSwitch | null;
  /** groups of work the connection may record; missing means the default everyday groups */
  groups?: string[];
}

/**
 * The answer to `drafts.prepare` and `drafts.record`: what was prepared and where the person looks at it.
 * `recorded` is true only when the whole draft was recorded; `revision` is the exact effect the app shows the person.
 */
export interface PartnerDraftView {
  draftId: string;
  sandboxId: string;
  reviewUrl: string;
  created: boolean;
  recorded: boolean;
  recordedCount: number;
  revision: string;
  steps: PartnerDraftStep[];
}

/** `prepare` with `tryOut`: what each step would be, with nothing kept: no draft, no number, no notice to the person. */
export interface PartnerTryOutView { triedOut: true; steps: Array<Omit<PartnerDraftStep, 'stepId' | 'status' | 'changedByPerson'>> }

/** `accountId` on a choice or an answer means "put it on this account". */
export interface PartnerQuestion {
  id: string;
  question: string;
  choices?: Array<{ label: string; accountId?: string }>;
  bankLineId?: string;
  /** `skipped`: the person has no answer. `not_needed`: the bank line was dealt with meanwhile. */
  status: 'open' | 'answered' | 'skipped' | 'not_needed';
  answer?: string;
  accountId?: string;
  askedAt: string;
  answeredAt?: string;
  /** kept with the books, never given to the app */
  answeredBy?: string;
}
export interface PartnerQuestionsView { questions: PartnerQuestion[]; reviewUrl: string; recorded: false }

/** What waits for a person's answer, for each connected app. */
export interface WaitingQuestions {
  grantId: string;
  app: string;
  questions: Array<Pick<PartnerQuestion, 'id' | 'question' | 'askedAt' | 'choices'> & {
    line?: { date: string; description: string; payee?: string; amountCents: number; currency: string };
  }>;
}

/** One bill of a connected app that waits for a decision, as its draft stands now. */
export interface HandoffBill {
  evidenceId: string;
  app: string;
  vendorName: string;
  number?: string;
  date: string;
  amountCents: number;
  currency: string;
}

/** The drafts page: what may be handed to an accountant, and what became of what was handed over. */
export interface HandoffDesk {
  handoffs: Array<{
    id: string;
    expiresAt: string;
    /** True for the accountant who decides, false for the owner who asked. */
    forMe: boolean;
    otherPerson: string;
    sandboxId: string;
    bills: Array<HandoffBill & { decision: 'pending' | 'applied' | 'rejected' }>;
  }>;
  waiting: HandoffBill[];
  reviewers: Array<{ uid: string; email: string }>;
}

export type PartnerDecision = 'waiting' | 'accepted' | 'accepted_with_changes' | 'partly_accepted' | 'rejected' | 'undone' | 'not_prepared';

export interface PartnerStatusView {
  id: string;
  kind: 'evidence' | 'proposal' | 'work_request' | 'draft' | 'questions';
  status: string;
  evidenceId?: string;
  proposalId?: string;
  sandboxId?: string;
  reviewUrl?: string;
  workRequestId?: string;
  steps?: PartnerDraftStep[];
  questions?: PartnerQuestion[];
  /** what the person decided, in one word for every kind of work, and what to do next */
  decision?: PartnerDecision;
  next?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PartnerRecordingLeft { upTo: number; leftToday: number | null; currency: string }
export interface PartnerLeft {
  day: string; startsAgainAt: string; requests: number; evidence: number; proposals: number;
  /** missing when this connection may not report problems: 0 would read as used up */
  supportReports?: number;
  /** null = the owner has not turned it on: everything waits for a person */
  recordAlone: PartnerRecordingLeft | null; recordThroughApp: PartnerRecordingLeft | null;
}
export interface PartnerBooksShape {
  currency: string | null; currencies: string[]; timeZone: string; fiscalYearStartMonth: number;
  /** the owner limits assistants to this one company */
  onlyCompany?: string;
  labels: Array<{
    id: string; name: string; isCompany: boolean; values: Array<{ id: string; name: string; under?: string; currency?: string }>; valuesNotShown?: number;
    requiredOnAccounts?: string[]; requiredSince?: string;
    /** no values are kept for this label, so every text is taken, and one nobody used gives zero in a report */
    anyText?: true;
    /** every line must carry a value (when `onlyIfUsed`: in entries that use the label); `refused`: work without it is not taken */
    requiredOnEveryLine?: { onlyIfUsed: boolean; eachValueMustBalance: boolean; refused: boolean };
  }>;
  reportsByLabel: string[]; labelFilter: string; postedEntriesIn: 'transactions';
  /** how many records there are of each kind, without the empty kinds */
  recordCounts?: Record<string, number>;
  /** the accounts in use, when there are few enough to give them all */
  accounts?: Array<{ id: string; name: string; type: string; code?: string }>;
  /** OR-12: how an app offers the person a page of reports; it is a link, so nothing is kept unless they keep it */
  ownPage: { how: string; link: string; reports: string[]; comparable: string[]; periods: string[] };
}

/** How the books work, for an assistant that connects for the first time. */
export interface PartnerModel {
  idea: string;
  rules: string[];
  labelling?: {
    form: string; where: Record<string, string>; split?: string; newValue?: string; newLabel: string;
    /** a whole step for `ledgerflow_prepare`; what stands in <…> is filled in */
    example?: { action: string; input: Record<string, unknown> };
  };
  sideBySide?: { reports: string[]; example: { report: string; params: Record<string, string> }; note: string };
}

export interface PartnerCapabilities {
  model?: PartnerModel;
  contractVersion: string;
  apiVersion: 'v1';
  policyVersion: string;
  client: { id: string; name: string; version?: string };
  workspace: { id: string; currency: string | null };
  grant: {
    id: string; operations: PartnerOperation[]; work?: PartnerWorkKind[]; fields: PartnerReportField[]; sources: string[];
    purpose: string; budget: PartnerBudget; usage: PartnerGrantPublic['usage']; expiresAt: string;
    plan: string; schedules: PartnerSchedule[]; recording: PartnerRecordingView;
    /** abilities that exist and the owner has not decided on yet */
    newOperations?: PartnerOperation[]; newOperationsAre?: string;
  };
  reports: Array<typeof PARTNER_REPORTS[number]>;
  /** with `books.read`: the books' own reports with every row, and what each one takes */
  bookReports?: PartnerBookReport[];
  operations: Array<typeof PARTNER_OPERATIONS[number]>;
  /** `pageSizeMax`: rows of the status list; `recordsPerAnswerMax`: records in one list or search */
  limits: { pageSizeMax: number; recordsPerAnswerMax?: number; maxRequestBytes: number; rateLimitPerMinute: number; maxUploadBytes: number; uploadPlaceTtlSeconds: number };
  mcp: { endpoint: string; transport: 'streamable-http'; supportedProtocolVersions: string[]; /** an app keeps a copy of the tools from the day it connected */ ifToolsDiffer?: string };
  prohibited: readonly string[];
  /** what `prohibited` is about: doing it directly, not preparing it */
  prohibitedMeans?: string;
  /** what this connection may still do today; amounts in minor units */
  left?: PartnerLeft;
  /** jobs of several steps this connection saved and has not finished: go on there */
  unfinished?: PartnerRun[];
  /** with `books.read`: the shape of these books */
  books?: PartnerBooksShape;
  /** with `setup.prepare`: what is set up, what is missing, and the one setup instruction text */
  setup?: Record<string, unknown>;
}

export interface PartnerErrorBody {
  status: 'error';
  code: string;
  message: string;
  retryable: boolean;
  correlationId: string;
  details?: unknown;
}

export interface PartnerTokenResponse {
  token_type: 'Bearer';
  access_token: string;
  expires_in: number;
  refresh_token: string;
  /** Space-separated operations, as OAuth 2.0 (RFC 6749 section 5.1) defines it. */
  scope: string;
  grant_id: string;
  workspace_id: string;
  contract_version: string;
}

export interface PartnerOAuthClientMetadata {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: 'none';
  client_id_issued_at: number;
  scope?: string;
}

export interface PartnerOAuthDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
  response_types_supported: string[];
  grant_types_supported: string[];
  token_endpoint_auth_methods_supported: string[];
  code_challenge_methods_supported: string[];
  scopes_supported: string[];
}

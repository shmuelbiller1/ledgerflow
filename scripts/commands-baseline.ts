import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { allRouteFiles } from './source-sets.mjs';

export interface CommandWriteCounts {
  writeRoutes: number;
  directBrowserWrites: number;
  routeSites: Record<string, number>;
  browserSites: Record<string, number>;
  /**
   * Writes by the sample company's own store (`src/lib/db/localStore.ts`). They are not direct writes
   * to a workspace — the demo has no workspace on the server — but they are counted, so "the browser
   * writes in exactly two places" is measurable rather than a claim.
   */
  localStoreWrites: number;
  localStoreSites: Record<string, number>;
}

const ROOT = process.cwd();
const SOURCE_ROOT = path.join(ROOT, 'src');
const WRITE_METHODS = new Set(['post', 'put', 'patch', 'delete']);
const BROWSER_WRITE_CALLS = new Set(['setDoc', 'updateDoc', 'deleteDoc', 'addDoc', 'writeBatch', 'runTransaction']);
const IGNORED_BROWSER_SEGMENTS = new Set(['server', 'tests']);
// the local store is where the sample company's writes live; it is counted, not ignored
const LOCAL_STORE_ROOT = 'lib/db';

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(file);
    return entry.isFile() && /\.(?:ts|tsx|js|jsx)$/.test(entry.name) ? [file] : [];
  });
}

function propertyName(node: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && node.argumentExpression && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
  return undefined;
}

function callName(node: ts.CallExpression): string | undefined {
  if (ts.isIdentifier(node.expression)) return node.expression.text;
  return propertyName(node.expression);
}

function stringValues(node: ts.Expression | undefined): string[] {
  if (!node) return [];
  if (ts.isStringLiteralLike(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(element => stringValues(ts.isExpression(element) ? element : undefined));
  return [];
}

function containsCommandRunnerCall(node: ts.Node): boolean {
  let found = false;
  // `runLegacyCommand` is the task/time/stage compatibility adapter; its implementation delegates to
  // executeCommand. `handleCreatePayment` is the same shape in paymentRoutes.ts: the handler is exported
  // for the two suites that call it directly, and its body is the runner invocation. `handleSaveBranding`
  // is the same shape in brandingRoutes.ts: its body runs the registered `workspace.branding` command
  // through executeCommand, and naming it keeps the authz door marker visible in the route registration.
  // Naming an unconverted helper here would not help it: the ratchet can only shrink, and the file's count fell.
  // `openSandbox`, `reviewSandbox` and `undoSandboxStep` are the SBX-1 review service (commands/sandboxReview.ts):
  // drafting writes only the sandbox overlay, never a real row; accepting replays each step through the shared
  // runner's validation, prepare, handler and audit path (`replayReviewedStep`), and undo calls
  // `runRegisteredCommand` on the step's recorded inverse. They are the proposal door of CMD-1 part 3, not a
  // second way to write the books.
  //
  // `recordFloFeedback`, `writeContentSharingPolicy`, `writeDiagnosticsPreference` and `recordProposalOutcome`
  // are the FLO-Q (#1456) quality service's single write door (src/server/services/floQualityService.ts).
  // They write the quality projection — a feedback row with its support case, one preference flag on the
  // person or the workspace, one proposal outcome — never a ledger, bank or document record, so there is no
  // book command for them to run through, no period lock and no accounting audit: a command transaction
  // around them would promise an atomicity with the books that does not exist. They keep their own
  // execution-keyed identity (a repeated report answers the case it already opened) and every admin read of
  // what they store writes its own access-log line. The routes that call them are covered by
  // src/tests/flo-quality-routes.test.ts.
  //
  // `startEvidenceIntakeRun`, `cancelAgentRun`, `setAgentRunPaused` and `materializeStagedRun` are the Section D workflow door
  // (src/server/services/agentRuns.ts, agentRunControl.ts, agentRunStaging.ts). They write only the private queue, run-progress and
  // review-sandbox overlay records, never a live ledger, bank, bill or document record: the worker later drafts through
  // `runRegisteredCommand`, staged bills enter the sandbox overlay, and accepting that overlay replays each step through the
  // shared command runner with the person's identity and live authorization. The queue needs its own commit-time key and lease
  // fencing, and the sandbox overlay its own revision, not a book-command transaction. Their routes are covered by
  // src/tests/section-d-evidence-intake-worker.test.ts, section-d-pause.test.ts and section-d-evidence-staging.test.ts.
  // `freezeReviewManifest` and `approveManifestGroup` are the Section F manifest door (commands/reviewManifest.ts):
  // freezing writes only the private reviewManifests row, and approval replays each frozen group through
  // `reviewSandbox`, the same proposal door as above. The manifest routes are covered by
  // src/tests/section-f-manifest-postgres.test.ts. `freezeNamedWorkspaceManifests` and
  // `approveNamedWorkspaceManifests` are the F09 named-workspace loop over that same manifest door;
  // they are covered by src/tests/section-gh-named-approval-postgres.test.ts.
  // `runRoundForWorkspace` is the daily-round workflow door (src/areas/assistant/server/dailyRound.ts):
  // its steps write through the existing services and command doors, and its stored step/lease record
  // keeps a resumed round from repeating finished work. The screen route and connected-AI tool only start
  // or resume that same workflow; they do not write book records themselves.
  const commandRunners = new Set(['executeCommand', 'executeLegacyCommand', 'previewCommand', 'runLegacyCommand', 'handleCreatePayment', 'handleSaveBranding', 'openSandbox', 'reviewSandbox', 'undoSandboxStep',
    'freezeReviewManifest', 'approveManifestGroup', 'freezeNamedWorkspaceManifests', 'approveNamedWorkspaceManifests',
    'recordFloFeedback', 'writeContentSharingPolicy', 'writeDiagnosticsPreference', 'recordProposalOutcome',
    'recordConnectAiEvent', 'runRoundForWorkspace',
    'startEvidenceIntakeRun', 'cancelAgentRun', 'setAgentRunPaused', 'materializeStagedRun',
    // Setup part 1: the one server save and its pending-plan door. They run every book change through the ordinary
    // commands under the caller's own role, remember finished steps and write only the private setupPlanSaves row;
    // the route itself chooses no account, rule or entry. See src/areas/setup/server/setupPlanSave.ts.
    'saveSetupPlan', 'preparePendingSetupPlan', 'approvePendingSetupPlan']);
  const visit = (child: ts.Node) => {
    if (ts.isCallExpression(child) && commandRunners.has(callName(child) || '')) found = true;
    if (!found) ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

/**
 * POST routes that write nothing, and are therefore not command work.
 *
 * A command exists so that a write is authorized, idempotent and audited in one place. A route that
 * only reads and answers does not need that: wrapping it would add a transaction and an audit entry
 * for work that changes nothing. Each exception names one route and why it is read-only, and
 * `commands-baseline.test.ts` checks that it still matches a real route, so an exception cannot
 * outlive the code it describes.
 */
export interface PostRouteException {
  file: string;
  /** The route's own path string, as the router declares it. */
  route: string;
  why: string;
}

export const READ_ONLY_ROUTE_EXCEPTIONS: readonly PostRouteException[] = [
  {
    file: 'src/server/routes/setupPlanRoutes.ts', route: '/check',
    why: 'Checks and tries a setup plan and previews label repairs in memory: problems, where real lines would go and one report cut by the labels. It saves nothing; the one server save runs only after the person says yes on /save or /pending/:pendingId/approve.',
  },
  {
    file: 'src/server/routes/setupPlanRoutes.ts',
    route: '/',
    why: 'Asks the setup model for a plan for new books and returns it. It writes nothing to the books: what the person '
      + 'accepts is saved by the ordinary commands. Only the use of the person\'s setup credit is recorded, like an assistant turn.',
  },
  {
    file: 'src/server/routes/sandboxRoutes.ts',
    route: '/:sandboxId/tools/:tool',
    why: 'The assistant\'s read tools (SBX-1): list, get and search records, run a report, explain a number, '
      + 'read a question, calculate. They are posted because a filter list or an account list does not fit in '
      + 'a link. Every one reads through the sandbox handle and answers; nothing is written or audited.',
  },
  {
    file: 'src/server/routes/sandboxRoutes.ts',
    route: '/:sandboxId/token',
    why: 'Issues a fresh assistant token for a sandbox the signed-in person already owns, signed from the '
      + 'session alone (auth/assistantToken.ts). It reads the binding and the live role; it writes nothing.',
  },
  {
    file: 'src/server/routes/sandboxRoutes.ts',
    route: '/:sandboxId/plan',
    why: 'The SBX-1 selection plan: POST carries the selected step ids and review revision. It reads the '
      + 'sandbox overlay and the workspace records, runs the same pure planner as acceptance, and answers '
      + 'counts, eligibility, exclusions and amounts without writing, auditing or accepting anything.',
  },
  {
    file: 'src/server/routes/agentRoutes.ts',
    route: '/books/:read',
    why: 'An outside assistant reads the books its owner opened to it (#1470 E11). It is posted because a filter list '
      + 'does not fit in a link. It answers records with the private numbers hidden; no book record is written.',
  },
  {
    file: 'src/server/routes/agentRoutes.ts',
    route: '/books/tools/:tool',
    why: 'The six explain-the-books read tools: an outside assistant asks for an explanation, comparison, document trace, '
      + 'books health check, cash forecast or bank-line suggestions. It is posted because account and label lists do not '
      + 'fit in a link. Every tool runs under the books.read grant through the shared read checks and writes nothing.',
  },
  {
    file: 'src/server/routes/agentRoutes.ts',
    route: '/actions/find',
    why: 'An outside assistant looks up which actions it may prepare and their input (#1470 E12). It searches the '
      + 'list of commands in memory; no book record is read or written.',
  },
  {
    file: 'src/areas/banking/routes/reconcileRoutes.ts',
    route: '/reconciliation/match',
    why: 'Suggests which uncleared entry an outside bank line matches, by amount, date and text. It '
      + 'reads the workspace and answers suggestions; nothing is marked, written or audited, so a '
      + 'command would add a transaction around a read.',
  },
  ...['/depreciation', '/inventory/wac', '/amortization', '/inventory/eoq', '/kpi', '/temporal', '/valuation'].map(route => ({
    file: 'src/server/routes/mathRoutes.ts',
    route,
    why: 'A calculator: it reads the numbers in the request body, hands them to TruthEngine and answers '
      + 'the result. The file opens no database at all — no workspace, no ledger and no audit entry — so '
      + 'a command would add a transaction, a workspace check and an idempotency record around arithmetic '
      + 'that changes nothing.',
  })),
  {
    file: 'src/server/routes/transactions/periodRoutes.ts',
    route: '/revaluation/preview',
    why: 'The same function /revaluation/run posts from, called with dryRun: true: it values the open foreign '
      + 'invoices and bills at a rate and answers the entries it would post. The service returns before any '
      + 'write on that flag (fxRevaluationService.ts), so the preview opens no transaction, records nothing '
      + 'and is audited for nothing. Its sibling /revaluation/run is the command period.fxrevaluation.',
  },
  {
    file: 'src/server/routes/labelingRoutes.ts',
    route: '/api/v1/label-transactions',
    why: 'A labelling engine: it reads the workspace\'s chart accounts and auto-rules, scores each entry in the '
      + 'request against them in memory, and answers the suggested account for each. It writes no entry, '
      + 'updates no rule, records no audit line and charges no usage, so a command would add a transaction, '
      + 'an idempotency record and a workspace write check around a calculation.',
  },
  {
    file: 'src/server/routes/labelingRoutes.ts',
    route: '/api/v1/forensics/anomaly-scan',
    why: 'A statistical scan: it reads up to 200 entries, computes the mean and standard deviation of their '
      + 'amounts and answers the ones more than 2.5 deviations out. Nothing is written, flagged, marked or '
      + 'audited, so a command would add a transaction around arithmetic.',
  },
  ...['/trust-reconciliation', '/rent-roll'].map(route => ({
    file: 'src/server/routes/leaseRoutes.ts',
    route,
    why: 'A calculator over the numbers in the request body: the security-deposit trust reconciliation and '
      + 'the property rent roll are pure functions in src/lib/verticalAccounting.ts, and the route answers '
      + 'their result. The rent roll reads the workspace\'s invoices to total what has been billed; nothing '
      + 'is written, marked or audited, so a command would add a transaction, an idempotency record and a '
      + 'workspace write check around arithmetic that changes nothing. The lease itself is still posted '
      + 'through the command (lease.capitalize), and revenue recognition through revenue.recognize.',
  })),
  {
    file: 'src/server/routes/brandingRoutes.ts', route: '/preview',
    why: 'Renders a synthetic sample invoice with the submitted branding. It saves no branding and cannot claim a stored document’s original.',
  },
  {
    file: 'src/server/routes/developerApiRoutes.ts', route: '/api/v1/bank/map',
    why: 'Reads chart accounts and suggests a mapping for the supplied rows. No bank lines, rules or ledger entries are written by the handler.',
  },
  {
    file: 'src/server/routes/ledgerMatchRoutes.ts', route: '/api/v1/ledger/match',
    why: 'Reads rules and recent entries to suggest a match in memory; the handler neither links a bank line nor posts an entry.',
  },
  {
    file: 'src/server/routes/reportRoutes.ts', route: '/explain',
    why: 'Explains report totals and counts existing evidence; accepts POST for large filters, not to change the books.',
  },
  {
    file: 'src/server/routes/logsUploadRoutes.ts', route: '/api/upload-bank-csv',
    why: 'Parses an uploaded bank CSV and deletes the temporary file. The response is a candidate list, not an import into the books.',
  },
  {
    file: 'src/server/routes/openItemImportRoutes.ts', route: '/preview',
    why: 'Validates the CSV against existing contacts, accounts and periods without saving documents. The separate /confirm still counts.',
  },
  {
    file: 'src/server/routes/floQualityRoutes.ts', route: '/feedback/preview',
    why: 'Builds the report preview the person reviews before Send: same membership, sharing policy and cleaner as a report, but writes no feedback row, support case, access log or quality record. A command would add a transaction around work that changes nothing.',
  },
];

/** Provider operations, not read-only: session starts, metered model tasks, and the payout
 * protocol whose local journal must follow the processor outcome, one vendor at a time. */
export const PROVIDER_ROUTE_EXCEPTIONS: readonly PostRouteException[] = [
  {
    file: 'src/areas/platform/routes.ts', route: '/api/v1/integrations/quickbooks/start',
    why: 'OPEN-1209 starts an Intuit OAuth2 sign-in: stores a pending connection with a one-time hashed state and answers the Intuit sign-in address. It changes no book record, needs the owner or accountant role (checked by the route middleware), and no book command can own the external provider handshake.',
  },
  {
    file: 'src/areas/platform/routes.ts', route: '/api/v1/integrations/quickbooks/disconnect',
    why: 'OPEN-1209 disconnects a QuickBooks connection: tries a best-effort token revoke at Intuit, then deletes the stored tokens in the connection vault, keeping already imported records. This is an external integration consent lifecycle change, not a book record, and needs the owner or accountant role.',
  },
  {
    file: 'src/server/routes/publicFreeInvoiceRoutes.ts', route: '/',
    why: 'Public capability save for /make-invoice (job 1): an account-less person saves one detached free-invoice record behind a high-entropy token. There is no workspace, book, or signed-in actor for a command to run as, no posting or numbering, and the record expires. The route is rate-limited, hash-stores only the token, and never writes a workspace collection.',
  },
  {
    file: 'src/server/routes/publicFreeInvoiceRoutes.ts', route: '/:token/email',
    why: 'The capability holder asks the server to email the stored free invoice to the customer address saved with it. Delivery is an external send with suppression, uses the shared PDF/template/mail stack, and changes no book record; a command cannot make it atomic with the mail provider and no workspace exists.',
  },
  {
    file: 'src/server/routes/sandboxRoutes.ts', route: '/assistant/turn',
    why: 'A member asks about live books in server-enforced read-only mode. A model call reserves and records plan usage, but never drafts or changes book records. Each retry is a new metered provider call; a command cannot make it atomic with the provider. See assistant-viewer-readonly.test.ts and assistant-speed-sbx2.test.ts.',
  },
  {
    file: 'src/server/routes/billingRoutes.ts', route: '/checkout',
    why: 'Opens a Stripe-hosted checkout session with a provider idempotency key. It does not upgrade a plan or grant credits; verification/webhook writes are separate.',
  },
  {
    file: 'src/server/routes/billingRoutes.ts', route: '/portal',
    why: 'Opens a short-lived Stripe billing portal session without updating any local subscription, workspace or book record.',
  },
  {
    file: 'src/server/routes/plaidRoutes.ts', route: '/create_link_token',
    why: 'Requests a short-lived Plaid Link token, optionally for update mode. It stores neither a bank connection nor statement lines.',
  },
  {
    file: 'src/server/routes/paymentRoutes.ts',
    route: '/payout-run',
    why: 'Sends real money: one processor transfer per vendor before any payment is recorded, and it '
      + 'answers 503 when the processor is not configured. The transfer is an external side effect '
      + 'that cannot be rolled back by a books transaction, so the route owns the per-item order '
      + '(replay, transfer, then the payment) and the per-vendor failures it reports. Each payment '
      + 'it records already goes through createPaymentIdempotent; wrapping the batch in a command '
      + 'would promise an atomicity the processor does not offer.',
  },
  {
    file: 'src/server/routes/inboundWebhookGatewayRoutes.ts',
    route: '/api/webhooks/:provider',
    why: 'INT-1 (#1073) external provider webhook gateway: verifies raw-body HMAC + replay window per integration connection and deduplicates in integrationInboxEvents; all downstream accounting mutations route exclusively through ingestExternalRecordViaCommand -> runRegisteredCommand.',
  },
  {
    file: 'src/server/routes/authRoutes.ts',
    route: '/api/v1/auth/password-sign-in',
    why: 'S-13 (#945) provider password-grant session start: exchanges credentials with Supabase GoTrue without accepting caller-supplied UIDs, records server-verified failed_login audit events for burst alerting, and never writes any workspace or book record.',
  },
  {
    file: 'src/server/routes/authRoutes.ts',
    route: '/api/v1/auth/sign-up',
    why: 'Public sign-up reserves one account slot in the shared admins/registrationSlots counter at the identity boundary before calling Supabase GoTrue, so concurrent or repeated requests cannot pass a count check. There is no signed-in actor or workspace for a book command to run as, and no book record is written.',
  },
  {
    file: 'src/server/routes/agentRoutes.ts', route: '/files/uploads',
    why: 'Connected-app hand-in place: returns a one-time upload path and stores no file or book record. It is an external app handshake; the file bytes themselves are taken only by the content route below.',
  },
  {
    file: 'src/server/routes/agentRoutes.ts', route: '/files/uploads/:uploadId/content',
    why: 'Connected-app raw file hand-in: the route must parse raw bytes itself with the 4.4 MB cap, then the service stores one document and checks plan storage and duplicates. A JSON command cannot own the raw-body boundary.',
  },
  {
    file: 'src/server/routes/agentRoutes.ts', route: '/bank-import',
    why: 'Connected-app bank statement hand-in: reads the already-uploaded statement and runs the existing bank import command (journal.bulk) for each line with its duplicate checks. The outer call is a provider-facing wrapper, not a second book write.',
  },
];

/**
 * A route registration is a call with a path and a handler: `.post(path, handler)`. A call with one
 * argument cannot be one — `FieldValue.delete()`, `ref.delete()` and `t.delete(ref)` in a transaction
 * are all document or field operations that happen to share the method names routes use. Counting them
 * made the ratchet measure every `delete` in the route folder, so apiKeys' four field deletions read as
 * four unconverted writes. Requiring the path and the handler keeps real routes (including the few
 * whose path is a constant or an array) and drops the false ones.
 */
function isRouteRegistration(node: ts.CallExpression): boolean {
  return WRITE_METHODS.has(callName(node) || '') && node.arguments.length >= 2;
}

function routeRegistrations(file: string): ts.CallExpression[] {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const registrations: ts.CallExpression[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && isRouteRegistration(node)) registrations.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return registrations;
}

const postExceptions = [...READ_ONLY_ROUTE_EXCEPTIONS, ...PROVIDER_ROUTE_EXCEPTIONS];

function matchesPostException(node: ts.CallExpression, route: string) {
  const pathArg = node.arguments[0];
  return callName(node) === 'post' && ts.isStringLiteralLike(pathArg) && pathArg.text === route;
}

/** An exemption must correspond to a live, unconverted POST registration, not to a comment or a string elsewhere. */
export function matchingUnconvertedPosts({ file, route }: PostRouteException): number {
  return routeRegistrations(path.join(ROOT, file)).filter(node => matchesPostException(node, route) && !containsCommandRunnerCall(node)).length;
}

export interface NonCommandRegistration {
  file: string;
  method: string;
  route: string;
  expression?: true;
}

/** Keep raw sites visible even when a protocol has a reviewed reason to stay outside CMD-1. */
export function scanNonCommandRegistrations(): NonCommandRegistration[] {
  return allRouteFiles(ROOT).map(file => path.join(ROOT, file)).flatMap(file => {
    const relativeFile = path.relative(ROOT, file).split(path.sep).join('/');
    const exceptions = postExceptions.filter(e => e.file === relativeFile);
    return routeRegistrations(file).flatMap(node => {
      const pathArg = node.arguments[0];
      // adminOperationsRoutes.ts is mounted at /api/v1/admin/operations with authenticate; its
      // router paths are relative, so the file itself is the admin boundary (F-02).
      const excluded = relativeFile === 'src/server/routes/adminOperationsRoutes.ts'
        || stringValues(pathArg).some(value => /(?:^|\/)\/?(?:admin|system)(?:\/|$)/.test(value.replace(/^\/+/, '')));
      if (excluded || exceptions.some(e => matchesPostException(node, e.route)) || containsCommandRunnerCall(node)) return [];
      const base = { file: relativeFile, method: callName(node)! };
      return ts.isStringLiteralLike(pathArg) ? [{ ...base, route: pathArg.text }]
        : [{ ...base, route: ts.isTemplateExpression(pathArg) ? pathArg.getText().slice(1, -1) : pathArg.getText(), expression: true as const }];
    });
  });
}

function countWriteRoutes(): { total: number; sites: Record<string, number> } {
  const registrations = scanNonCommandRegistrations();
  const sites: Record<string, number> = {};
  for (const { file } of registrations) sites[file] = (sites[file] || 0) + 1;
  return { total: registrations.length, sites: Object.fromEntries(Object.entries(sites).sort(([a], [b]) => a.localeCompare(b))) };
}

function isIgnoredBrowserFile(file: string): boolean {
  const relative = path.relative(SOURCE_ROOT, file).split(path.sep).join('/');
  if (/\.(?:test|spec)\.[jt]sx?$/.test(relative)) return true;
  return [...IGNORED_BROWSER_SEGMENTS].some(segment => relative === segment || relative.startsWith(`${segment}/`) || relative.includes(`/${segment}/`));
}

/** Count the direct PostgREST spelling too, not just the Firestore-shaped browser helpers. */
export function isDirectBrowserWrite(node: ts.CallExpression): boolean {
  const method = callName(node) ?? '';
  if (BROWSER_WRITE_CALLS.has(method)) return true;
  if (method === 'rpc' && stringValues(node.arguments[0]).some(fn => /^lf_(set|update|delete|batch)$/.test(fn))) return true;
  if (!['insert', 'update', 'upsert', 'delete'].includes(method)) return false;
  const methodAccess = node.expression;
  if (!ts.isPropertyAccessExpression(methodAccess) && !ts.isElementAccessExpression(methodAccess)) return false;
  return ts.isCallExpression(methodAccess.expression) && callName(methodAccess.expression) === 'from';
}

function countDirectBrowserWrites(): { total: number; sites: Record<string, number>; localTotal: number; localSites: Record<string, number> } {
  const sites: Record<string, number> = {};
  const localSites: Record<string, number> = {};
  for (const file of walk(SOURCE_ROOT)) {
    if (isIgnoredBrowserFile(file)) continue;
    const source = fs.readFileSync(file, 'utf8');
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    let count = 0;
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && isDirectBrowserWrite(node)) count += 1;
      ts.forEachChild(node, visit);
    };
    visit(ast);
    if (!count) continue;
    const relative = path.relative(ROOT, file).split(path.sep).join('/');
    const inLocalStore = path.relative(SOURCE_ROOT, file).split(path.sep).join('/').startsWith(`${LOCAL_STORE_ROOT}/`);
    (inLocalStore ? localSites : sites)[relative] = count;
  }
  const sortSites = (entries: Record<string, number>) => Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)));
  return {
    total: Object.values(sites).reduce((sum, n) => sum + n, 0),
    sites: sortSites(sites),
    localTotal: Object.values(localSites).reduce((sum, n) => sum + n, 0),
    localSites: sortSites(localSites),
  };
}

export function scanCommandWrites(): CommandWriteCounts {
  const routes = countWriteRoutes();
  const browser = countDirectBrowserWrites();
  return {
    writeRoutes: routes.total,
    directBrowserWrites: browser.total,
    routeSites: routes.sites,
    browserSites: browser.sites,
    localStoreWrites: browser.localTotal,
    localStoreSites: browser.localSites,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(scanCommandWrites(), null, 2));
}

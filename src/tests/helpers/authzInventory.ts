/** SEC-1: source discovery, not an authorization oracle. No requests, DB access or writes. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { isDeepStrictEqual } from 'node:util';
import { commandRegistry } from '../../server/commands/defaultRegistry';
import { ASSISTANT_READ_TOOL_NAMES, proposedToolName } from '../../server/services/assistantToolDefinitions';
import { API_KEY_SCOPE_IDS } from '../../lib/apiScopes';

export interface Surface {
  id: string;
  kind: string;
  source: string;
  line: number;
  operation: string;
  fingerprint: string;
  policy: string;
  details: Record<string, unknown>;
  relatedTests: string[];
  evidence: 'SOURCE_PATTERN';
}

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const compact = (text: string) => text.replace(/\s+/g, ' ').trim();
const expression = (node: ts.Node, source: ts.SourceFile) => compact(node.getText(source));
const exported = (node: ts.Node) => ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);

export function filesUnder(root: string, directory: string): string[] {
  const full = path.join(root, directory);
  if (!fs.existsSync(full)) return [];
  return fs.readdirSync(full, { withFileTypes: true }).flatMap(entry => {
    const relative = `${directory}/${entry.name}`;
    return entry.isDirectory() ? filesUnder(root, relative) : [relative];
  }).sort(compare);
}

/** Keep unresolved expressions (loop paths, computed methods, aliases) visible instead of dropping them. */
export function discoverTypeScript(file: string, text: string): Omit<Surface, 'id' | 'relatedTests' | 'evidence'>[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const rows: ReturnType<typeof discoverTypeScript> = [];
  const routers = new Set(['app', 'router']);
  const providers = new Set(['fetch', 'safeFetch', 'axios', 'plaidClient', 'stripe', 'transport']);
  const external = /^(?:@supabase\/|@google\/genai$|stripe$|plaid$|axios$|jose$)/;
  const visitAll = (node: ts.Node, visit: (node: ts.Node) => void) => { visit(node); ts.forEachChild(node, child => visitAll(child, visit)); };
  visitAll(source, node => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && external.test(node.moduleSpecifier.text)) {
      const clause = node.importClause;
      if (clause?.name) providers.add(clause.name.text);
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const specifier of clause.namedBindings.elements) providers.add(specifier.name.text);
      }
    }
    if (ts.isVariableDeclaration(node) && node.initializer && /(?:^|\.)Router\s*\(/.test(node.initializer.getText(source))) routers.add(node.name.getText(source));
    if (ts.isParameter(node) && node.type && /\b(?:Router|Express)\b/.test(node.type.getText(source))) routers.add(node.name.getText(source));
  });
  // SDK objects are often constructed locally (client.models.generateContent, stripe.checkout...).
  visitAll(source, node => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isNewExpression(node.initializer)) {
      const constructor = node.initializer.expression.getText(source).split('.')[0];
      if (providers.has(constructor)) providers.add(node.name.getText(source));
    }
  });
  const add = (kind: string, node: ts.Node, operation: string, policy: string, details: Record<string, unknown>) => {
    rows.push({ kind, source: file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      operation, fingerprint: digest(node.getText(source)), policy, details });
  };
  const isRouter = (node: ts.Expression): boolean => {
    if (ts.isIdentifier(node)) return routers.has(node.text) || /Router$/.test(node.text);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) return isRouter(node.expression.expression);
    return false;
  };
  visitAll(source, node => {
    if (ts.isCallExpression(node)) {
      const callee = expression(node.expression, source);
      const access = ts.isPropertyAccessExpression(node.expression) ? node.expression : undefined;
      const computed = ts.isElementAccessExpression(node.expression) ? node.expression : undefined;
      const receiver = access?.expression ?? computed?.expression;
      const method = access?.name.text ?? (computed ? expression(computed.argumentExpression, source) : '');
      if (receiver && isRouter(receiver)) {
        const known = /^(get|post|put|patch|delete|head|options|all|use|route)$/i.test(method);
        if (known || computed) {
          const route = node.arguments[0];
          const pathless = method === 'use' && route && (ts.isArrowFunction(route) || ts.isFunctionExpression(route) || (node.arguments.length === 1 && !ts.isStringLiteralLike(route) && !ts.isArrayLiteralExpression(route)));
          const pathExpression = pathless ? '(pathless middleware)' : route ? expression(route, source) : '(no arguments)';
          const middleware = node.arguments.slice(pathless ? 0 : 1).filter(arg => !ts.isArrowFunction(arg) && !ts.isFunctionExpression(arg)).map(arg => expression(arg, source));
          const guardCalls = new Set<string>();
          visitAll(node, child => {
            if (ts.isCallExpression(child) && /(?:auth|[Rr]ole|[Mm]ember|[Oo]wn|[Ss]cope|[Aa]ccess|[Ss]ession|[Ss]ign[Ii]n|executeCommand|[Tt]oken|[Ss]andbox)/.test(child.expression.getText(source))) guardCalls.add(expression(child.expression, source));
          });
          add(method === 'use' ? 'express-mount' : 'express-route', node, `${expression(receiver, source).split('(')[0]}.${method} ${pathExpression}`, 'route-unreviewed', {
            method: method.toUpperCase(), pathExpression, middleware, guardCallCandidates: [...guardCalls].sort(compare),
            pathResolution: pathless ? 'pathless' : route && (ts.isStringLiteral(route) || ts.isNoSubstitutionTemplateLiteral(route)) ? 'literal-local-path' : 'expression-needs-expansion',
            note: 'Local registration, not a resolved URL. Mount inheritance and guard effectiveness require review.',
          });
        }
      }
      if (method === 'rpc' || (ts.isIdentifier(node.expression) && node.expression.text === 'rpc' && file.startsWith('src/lib/db/'))) {
        add('browser-rpc-call', node, callee + '(' + node.arguments.map(arg => expression(arg, source)).join(', ') + ')', 'browser-rls', {});
      }
      const root = callee.split(/[.([?]/)[0];
      if (providers.has(root) || /^(?:getSupabase|getStripe)\(/.test(callee) || /(?:^|\.)(?:fetch|safeFetch|transport|generateContent|generateContentStream|transactionsSync|transactionsGet|itemRemove|linkTokenCreate|itemPublicTokenExchange|webhookVerificationKeyGet)$/.test(callee)) {
        add('outbound-call-candidate', node, callee, 'outbound-unreviewed', {
          targetExpression: node.arguments[0] ? expression(node.arguments[0], source).slice(0, 240) : null,
          note: 'Includes SDK constructors/local helpers and may be a false positive; not proof of network I/O or SSRF.',
        });
      }
    }
    if (file.startsWith('src/lib/db/') && ts.isFunctionDeclaration(node) && node.name && node.body && exported(node)) {
      add('browser-db-function', node, node.name.text, 'browser-rls', {});
    }
    if (file.startsWith('src/lib/db/') && ts.isVariableStatement(node) && exported(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (declaration.initializer && (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer))) add('browser-db-function', declaration, declaration.name.getText(source), 'browser-rls', {});
      }
    }
    if (file === 'src/server/jobs/jobRegistry.ts' && ts.isObjectLiteralExpression(node)) {
      const properties = new Map(node.properties.filter(ts.isPropertyAssignment).map(p => [p.name.getText(source), p.initializer]));
      const id = properties.get('id');
      if (id && (properties.has('run') || properties.has('schedule'))) add(properties.has('run') ? 'scheduled-job' : 'cron-endpoint', node, expression(id, source), 'job-privileged', Object.fromEntries([...properties].map(([key, value]) => [key, expression(value, source)])));
    }
  });
  return rows;
}

/** Mask non-structural SQL while retaining offsets/newlines for declaration and statement boundaries. */
function sqlStructure(text: string): string {
  const masked = text.split('');
  const erase = (start: number, end: number) => {
    for (let j = start; j < end; j++) if (text[j] !== '\n') masked[j] = ' ';
  };
  let i = 0;
  while (i < text.length) {
    const start = i;
    if (text.startsWith('--', i)) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
    } else if (text.startsWith('/*', i)) {
      let depth = 1;
      i += 2;
      while (i < text.length && depth) {
        if (text.startsWith('/*', i)) { depth++; i += 2; }
        else if (text.startsWith('*/', i)) { depth--; i += 2; }
        else i++;
      }
      if (depth) throw new Error('Unterminated SQL comment in authorization inventory');
    } else if (text[i] === "'" || text[i] === '"') {
      const quote = text[i++];
      let closed = false;
      while (i < text.length) {
        if (text[i] === quote && text[i + 1] === quote) i += 2;
        else if (text[i] === quote) { i++; closed = true; break; }
        else if (text[i] === '\\' && quote === "'") i += 2;
        else i++;
      }
      if (!closed) throw new Error('Unterminated SQL quote in authorization inventory');
    } else if (text[i] === '$') {
      const delimiter = /^\$(?:[A-Za-z_][\w]*)?\$/.exec(text.slice(i));
      if (!delimiter) { i++; continue; }
      const close = text.indexOf(delimiter[0], i + delimiter[0].length);
      if (close < 0) throw new Error('Unterminated SQL body in authorization inventory');
      i = close + delimiter[0].length;
    } else { i++; continue; }
    erase(start, i);
  }
  return masked.join('');
}

/** Historical definitions, including replaced functions; deployed grants are intentionally not inferred. */
export function discoverSql(file: string, text: string): ReturnType<typeof discoverTypeScript> {
  const rows: ReturnType<typeof discoverTypeScript> = [];
  const structure = sqlStructure(text);
  for (const match of structure.matchAll(/\bcreate\s+(?:or\s+replace\s+)?function\b/gi)) {
    const start = match.index!;
    const name = /^\s*((?:"(?:[^"]|"")+"|[\w]+)(?:\.(?:"(?:[^"]|"")+"|[\w]+))?)\s*\(/.exec(text.slice(start + match[0].length));
    if (!name) throw new Error(`Unresolved SQL function name in ${file}`);
    const terminator = structure.indexOf(';', start);
    if (terminator < 0) throw new Error(`Unterminated SQL function statement in ${file}`);
    const end = terminator + 1;
    const attributes = structure.slice(start, end);
    rows.push({ kind: 'sql-function-definition', source: file, line: text.slice(0, start).split('\n').length,
      operation: name[1], fingerprint: digest(text.slice(start, end)), policy: 'sql-unreviewed', details: {
        securityDefiner: /\bsecurity\s+definer\b/i.test(attributes),
        note: 'Migration history only; later replacements, grants, RLS and applied deployment state need verification.',
      } });
  }
  return rows;
}

export const AUTHZ_POLICIES = {
  'route-unreviewed': {
    callers: 'UNKNOWN: inspect local middleware, inherited mounts, delegated executor and exact target record',
    workspaceSource: 'UNKNOWN: body/query/params/token/stored-record must be traced for each operation',
    roleCheck: 'UNKNOWN: guardCallCandidates are navigation hints, not established effective policy',
    privilegedConnection: 'UNKNOWN: server routes can reach privileged DB; a route registration does not prove a write',
  },
  'command-workspace': {
    callers: 'Declared roles (details.roles); API-key/person/admin restrictions are separate metadata',
    workspaceSource: 'Invocation envelope; executor loads workspace; target-record workspace comparison still needs review',
    roleCheck: 'src/server/utils/commandExecutor.ts and command-specific authorizeInput/handler',
    privilegedConnection: 'YES: command executor uses server DB/transaction; sandbox may substitute overlay',
  },
  'command-person': {
    callers: 'Signed-in person on own account; roles metadata is informational, not a workspace grant',
    workspaceSource: 'person:<uid> derived by executor; not a workspace',
    roleCheck: 'src/server/utils/commandExecutor.ts person branch; per-command API-key exceptions in details',
    privilegedConnection: 'YES: server DB; per-target account/group ownership still needs review',
  },
  'browser-rls': {
    callers: 'Supabase session or isolated guest session; exported helper is not an authorization boundary',
    workspaceSource: 'Caller-supplied document/query or RPC arguments; real row authority must come from RLS/functions',
    roleCheck: 'Applied Supabase policies and lf_* functions; no effective grants inferred from helper names',
    privilegedConnection: 'NO for browser client; RPC may invoke SECURITY DEFINER (review SQL separately)',
  },
  'sql-unreviewed': {
    callers: 'UNKNOWN: effective EXECUTE grants, schema access, triggers and later migrations must be checked',
    workspaceSource: 'UNKNOWN: function arguments, row data, JWT and called functions require review',
    roleCheck: 'UNKNOWN: this is a historical function definition, not deployed-policy evidence',
    privilegedConnection: 'See details.securityDefiner; invoker functions can also be called by privileged server',
  },
  'assistant-read': {
    callers: 'Assistant tool dispatcher; token binding, open sandbox and live membership need path-specific verification',
    workspaceSource: 'Sandbox/token binding, not model-supplied authority; verify dispatcher and underlying readers',
    roleCheck: 'src/server/services/assistantRouter.ts and src/server/routes/sandboxRoutes.ts',
    privilegedConnection: 'YES/POSSIBLE: tools use server live/overlay readers; calculate may be pure',
  },
  'assistant-proposal': {
    callers: 'Candidate command-derived proposal tool; availability is filtered by assistantCatalog, not all offered per turn',
    workspaceSource: 'Sandbox/token binding; live acceptance is a separate person-authorized operation',
    roleCheck: 'assistantCatalog + assistantRouter + command metadata; proposal is not acceptance',
    privilegedConnection: 'YES: sandbox overlay; acceptance must reauthorize before live writes',
  },
  'api-key-scope': {
    callers: 'Provisioned workspace key; scope alone does not grant membership, role or personal-account authority',
    workspaceSource: 'Stored key workspace; compare target workspace and route/command policy',
    roleCheck: 'src/server/auth/apiAuthenticate.ts requiredApiKeyScope + commandExecutor.ts',
    privilegedConnection: 'INDIRECT: credential gate before server handlers',
  },
  'job-privileged': {
    callers: 'CRON_SECRET bearer via cronRoutes, or standalone scheduler; jobs must enforce their own tenant selection',
    workspaceSource: 'Job-selected stored records across workspaces; not an end-user workspace grant',
    roleCheck: 'cronRoutes.ts isCronRequest; standaloneScheduler.ts claimRun; per-job eligibility remains unreviewed',
    privilegedConnection: 'YES: background services use server DB',
  },
  'outbound-unreviewed': {
    callers: 'UNKNOWN: trace caller/command/job, sandbox effects guard and destination authority',
    workspaceSource: 'UNKNOWN: provider call may be global, workspace-specific, or pure SDK setup',
    roleCheck: 'UNKNOWN: safeFetch/SDK usage alone does not prove URL or record authorization',
    privilegedConnection: 'UNKNOWN: network candidate only; provider credentials are a separate privilege boundary',
  },
} as const;

export function collectAuthzInventory(root = process.cwd()): Surface[] {
  const sources = [...filesUnder(root, 'src'), ...filesUnder(root, 'assistant'), ...filesUnder(root, 'api'), 'server.ts']
    .filter(file => /\.[cm]?[jt]sx?$/.test(file) && !/(?:^|\/)tests\//.test(file) && !/\.test\.[jt]sx?$/.test(file) && !file.endsWith('.d.ts')).sort(compare);
  const tests = filesUnder(root, 'src/tests').filter(file => /\.test\.tsx?$/.test(file)).map(file => ({ file, text: fs.readFileSync(path.join(root, file), 'utf8') }));
  const sourceText = new Map(sources.map(file => [file, fs.readFileSync(path.join(root, file), 'utf8')]));
  const rows = sources.flatMap(file => discoverTypeScript(file, sourceText.get(file)!));
  rows.push(...filesUnder(root, 'supabase/migrations').filter(file => file.endsWith('.sql')).flatMap(file => discoverSql(file, fs.readFileSync(path.join(root, file), 'utf8'))));
  // SHA-256 fingerprints static source text, never passwords/API keys; metadata is compared structurally too.
  const supplemental = (kind: string, operation: string, source: string, policy: string, details: Record<string, unknown>) => rows.push({ kind, operation, source, line: 1, fingerprint: digest(sourceText.get(source)!), policy, details });
  for (const command of commandRegistry.list()) {
    const details = {
      roles: [...command.roles], scope: command.scope ?? 'workspace', risk: command.risk,
      apiKeyScope: command.apiKeyScope ?? null, peopleOnly: command.peopleOnly ?? false,
      apiKeyAllowed: command.apiKeyAllowed ?? false, denyWorkspaceApiKey: command.denyWorkspaceApiKey ?? false,
      allowPlatformAdmin: command.allowPlatformAdmin ?? false, recentSignInSec: command.recentSignInSec ?? null,
      authorizeInput: !!command.authorizeInput, dated: command.dated ?? null, capacity: command.capacity ?? null,
    };
    const definitionSource = sources.find(file => (file.startsWith('src/server/commands/') || /^src\/areas\/[^/]+\/commands\//.test(file)) && new RegExp(`name:\\s*['"]${command.name.replace('.', '\\.')}['"]`).test(sourceText.get(file)!));
    supplemental('command', command.name, definitionSource ?? 'src/server/commands/defaultRegistry.ts', command.scope === 'person' ? 'command-person' : 'command-workspace', details);
    supplemental('assistant-proposal-tool', proposedToolName(command.name), 'src/server/services/agentOperations.ts', 'assistant-proposal', { command: command.name, ...details });
  }
  supplemental('assistant-proposal-tool', 'propose_batch', 'src/server/services/agentOperations.ts', 'assistant-proposal', { command: 'multiple; each checked against draftableCommands and reviewSandbox', maxSteps: 50 });
  for (const name of ASSISTANT_READ_TOOL_NAMES) supplemental('assistant-read-tool', name, 'src/server/services/agentOperations.ts', 'assistant-read', {});
  for (const scope of API_KEY_SCOPE_IDS) supplemental('api-key-scope', scope, 'src/lib/apiScopes.ts', 'api-key-scope', {});
  const occurrences = new Map<string, number>();
  return rows.map(row => {
    const key = `${row.kind}:${row.source}:${row.operation}`;
    const count = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, count);
    // Exact literal references/imports are only test-discovery hints. They do not establish assertions.
    const stem = path.posix.basename(row.source).replace(/\.[^.]+$/, '');
    const relatedTests = tests.filter(test => test.text.includes(`/${stem}'`) || test.text.includes(`/${stem}"`) ||
      (row.kind === 'command' && (test.text.includes(`'${row.operation}'`) || test.text.includes(`"${row.operation}"`)))).map(test => test.file);
    return { id: `${key}#${count}`, ...row, relatedTests, evidence: 'SOURCE_PATTERN' as const };
  }).sort((a, b) => compare(a.id, b.id));
}

/** What the committed file keeps. Line numbers and test hints change with unrelated edits; they are computed when needed. */
export type RecordedSurface = Omit<Surface, 'line' | 'relatedTests'>;
export function recordedSurface({ line: _line, relatedTests: _relatedTests, ...kept }: Surface): RecordedSurface {
  return kept;
}

export interface ReviewedCoverage {
  id: string;
  fingerprint: string;
  policy: string;
  details: Record<string, unknown>;
  tests: string[];
  assertions: string;
  reviewedAtRevision: string;
}

/** Manual assertion evidence lives separately: regeneration cannot erase it or silently refresh its revision. */
export function reviewedCoverageProblems(entries: Surface[], reviews: ReviewedCoverage[]): string[] {
  const current = new Map(entries.map(entry => [entry.id, entry]));
  const seen = new Set<string>();
  return reviews.flatMap(review => {
    const entry = current.get(review.id);
    const problems: string[] = [];
    if (seen.has(review.id)) problems.push(`Duplicate coverage association: ${review.id}`);
    seen.add(review.id);
    if (!entry) problems.push(`Retired or unknown coverage entry: ${review.id}`);
    else if (entry.fingerprint !== review.fingerprint || entry.policy !== review.policy || !isDeepStrictEqual(entry.details, review.details)) problems.push(`Stale assertion evidence needs re-review: ${review.id}`);
    if (!review.tests.length || !review.assertions.trim() || !/^[a-f0-9]{40}$/.test(review.reviewedAtRevision)) problems.push(`Incomplete assertion evidence: ${review.id}`);
    return problems;
  });
}

/**
 * Permission map generator (phase 0 baseline).
 *
 * Captures every door from the live surfaces: the real Express stack, the command registry,
 * jobRegistry, Flo tools, partner operations and browser RPC calls. Actions come only from the
 * declared actions in code; nobody edits a generated map by hand.
 *
 *   npx tsx scripts/permission-map/collect.ts --write [--accept-action <id>…]
 *   npx tsx scripts/permission-map/collect.ts --check
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allDeclaredActions } from '../../src/areas/platform/server/authz/declarations';
import { declarationHash } from '../../src/areas/platform/server/authz/declarationHash';
import type { ActionDeclaration } from '../../src/areas/platform/domain/authz/definition';
import { BACKGROUND_JOBS, CRON_SCHEDULES } from '../../src/server/jobs/jobRegistry';
import { commandRegistry } from '../../src/server/commands/defaultRegistry';
import { ASSISTANT_READ_TOOL_NAMES, proposedToolName } from '../../src/server/services/assistantToolDefinitions';
import { PARTNER_OPERATIONS } from '../../src/lib/agentPartnerContract';
import { collectRuntimeRoutes } from '../../src/tests/helpers/authzRuntimeRoutes';
import { nextPinnedActions, pinExactNames } from './pin';

export const GENERATOR_VERSION = '1.0.0';
export const BASELINE_FILE = 'docs/security/permission-map.baseline.json';
export const PINNED_FILE = 'docs/security/permission-map.pinned.json';

export type DoorKind = 'route' | 'webhook' | 'command' | 'flo_tool' | 'partner_operation' | 'job' | 'browser_rpc';
export interface MapDoor {
  id: string;
  kind: DoorKind;
  surface: string;
  /** Action ids declared in code for this door; empty until the phase that moves the door. */
  actions: string[];
  inferred: {
    tables: string[];
    writes: string[];
    fields: string[];
    external: string[];
  };
  details?: Record<string, unknown>;
}

export interface DoorCounts {
  route: number;
  webhook: number;
  command: number;
  flo_tool: number;
  partner_operation: number;
  job: number;
  browser_rpc: number;
  total: number;
}

export interface PermissionMapBaseline {
  schemaVersion: 1;
  generator: string;
  generatorVersion: string;
  revision: string;
  counts: DoorCounts;
  sources: Record<DoorKind, string>;
  doors: MapDoor[];
}

export interface PinnedActionLine {
  id: string;
  declarationHash: string;
  doorList: string[];
  status: ActionDeclaration['status'];
  effect: ActionDeclaration['effect'];
  recheckInTransaction: boolean;
}

export interface PermissionMapPinned {
  schemaVersion: 1;
  comment: string;
  baselineRevision: string;
  generatorVersion: string;
  counts: DoorCounts;
  doorsDigest: string;
  actions: PinnedActionLine[];
}

function sortStrings(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function browserRpcFunctions(): string[] {
  const source = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/db/firestore.ts'), 'utf8');
  return sortStrings([...source.matchAll(/rpc\([^,]+,\s*'(lf_[a-z_]+)'/g)].map(match => match[1]));
}

function routeActionFor(method: string, routePath: string): string[] {
  const upper = method.toUpperCase();
  const patterns: Array<{ method: string; path: RegExp; action: string }> = [
    { method: 'POST', path: /^\/api\/v1\/system\/db-policy\/compare$/, action: 'platform.db_policy.compare' },
    { method: 'POST', path: /^\/api\/webhook\/stripe$/, action: 'payments.stripe_payment.record' },
    { method: 'PUT', path: /^\/api\/v1\/workspaces\/[^/]+\/branding$/, action: 'workspace.payment_instructions.set' },
    { method: 'GET', path: /^\/api\/v1\/workspaces\/[^/]+\/export$/, action: 'workspace.backup.export' },
    { method: 'POST', path: /\/payouts?(\/run)?$/, action: 'payments.payout.run' },
    { method: 'POST', path: /^\/api\/v1\/workspaces\/[^/]+\/invites\/accept$/, action: 'workspace.invite.accept' },
  ];
  return patterns.filter(p => p.method === upper && p.path.test(routePath)).map(p => p.action);
}

function commandActionFor(name: string): string[] {
  return allDeclaredActions().some(declaration => declaration.id === name) ? [name] : [];
}

function floActionFor(tool: string): string[] {
  return allDeclaredActions().some(declaration => declaration.id === tool) ? [tool] : [];
}

function pushDoor(doors: MapDoor[], door: MapDoor): void {
  doors.push(door);
}

function revisionOf(requested?: string): string {
  if (requested) return requested;
  try {
    return execFileSync('git', ['rev-parse', 'origin/main'], { encoding: 'utf8' }).trim(); // NOSONAR: S4036 — no PATH environment manipulation; standard child_process exec
  } catch {
    try {
      return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); // NOSONAR: S4036 — no PATH environment manipulation; standard child_process exec
    } catch {
      return 'unknown';
    }
  }
}

export function doorCountsOf(doors: MapDoor[]): DoorCounts {
  const counts: DoorCounts = { route: 0, webhook: 0, command: 0, flo_tool: 0, partner_operation: 0, job: 0, browser_rpc: 0, total: 0 };
  for (const door of doors) counts[door.kind] += 1;
  counts.total = doors.length;
  return counts;
}

export function doorsDigest(doors: MapDoor[]): string {
  const canonical = doors.map(door => ({
    id: door.id, kind: door.kind, surface: door.surface, actions: door.actions,
  }));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function pinnedActionsOf(actions: ActionDeclaration[]): PinnedActionLine[] {
  return actions.map(declaration => ({
    id: declaration.id,
    declarationHash: declarationHash(declaration),
    doorList: sortStrings(declaration.doors ?? []),
    status: declaration.status,
    effect: declaration.effect,
    recheckInTransaction: declaration.recheckInTransaction,
  })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export async function collectPermissionMap(options: { revision?: string } = {}): Promise<PermissionMapBaseline> {
  const doors: MapDoor[] = [];
  const routes = await collectRuntimeRoutes();
  for (const route of routes) {
    const id = `route:${route.method} ${route.path}`;
    const isWebhook = /\/webhooks?(\/|$)/i.test(route.path);
    const actions = routeActionFor(route.method, route.path);
    pushDoor(doors, {
      id: isWebhook ? `webhook:${route.method} ${route.path}` : id,
      kind: isWebhook ? 'webhook' : 'route',
      surface: `${route.method} ${route.path}`,
      actions,
      inferred: { tables: [], writes: [], fields: [], external: [] },
      details: isWebhook ? { provider: route.path.includes('stripe') ? 'stripe' : route.path.includes('plaid') ? 'plaid' : 'other' } : {},
    });
  }
  for (const command of commandRegistry.list()) {
    pushDoor(doors, {
      id: `command:${command.name}`,
      kind: 'command',
      surface: command.name,
      actions: commandActionFor(command.name),
      inferred: { tables: [], writes: [], fields: [], external: [] },
      details: {
        scope: command.scope ?? 'workspace',
        roles: [...command.roles],
        risk: command.risk,
        apiKeyScope: command.apiKeyScope ?? '',
        peopleOnly: command.peopleOnly === true,
        apiKeyAllowed: command.apiKeyAllowed === true,
        recentSignInSec: command.recentSignInSec,
        dated: command.dated,
        checksOwnWorlds: command.checksOwnWorlds === true,
      },
    });
  }
  for (const tool of ASSISTANT_READ_TOOL_NAMES) {
    pushDoor(doors, {
      id: `flo:${tool}`, kind: 'flo_tool', surface: tool, actions: floActionFor(tool),
      inferred: { tables: [], writes: [], fields: [], external: [] }, details: { role: 'read_tool' },
    });
  }
  for (const command of commandRegistry.list()) {
    const tool = proposedToolName(command.name);
    pushDoor(doors, {
      id: `flo:${tool}`, kind: 'flo_tool', surface: tool, actions: floActionFor(tool),
      inferred: { tables: [], writes: [], fields: [], external: [] }, details: { role: 'proposal_tool', command: command.name },
    });
  }
  pushDoor(doors, {
    id: 'flo:propose_batch', kind: 'flo_tool', surface: 'propose_batch', actions: [],
    inferred: { tables: [], writes: [], fields: [], external: [] }, details: { role: 'batch_proposal_tool' },
  });
  for (const operation of PARTNER_OPERATIONS) {
    pushDoor(doors, {
      id: `partner:${operation.name}`, kind: 'partner_operation', surface: operation.name,
      actions: floActionFor(operation.name),
      inferred: { tables: [], writes: [], fields: [], external: [] },
      details: { method: operation.method, path: operation.path, write: operation.write },
    });
  }
  for (const job of BACKGROUND_JOBS) {
    pushDoor(doors, {
      id: `job:${job.id}`, kind: 'job', surface: job.id, actions: [],
      inferred: { tables: [], writes: [], fields: [], external: [] }, details: { cron: job.cron },
    });
  }
  for (const schedule of CRON_SCHEDULES) {
    pushDoor(doors, {
      id: `job:cron:${schedule.id}`, kind: 'job', surface: schedule.path, actions: [],
      inferred: { tables: [], writes: [], fields: [], external: [] }, details: { schedule: schedule.schedule, path: schedule.path },
    });
  }
  for (const fn of browserRpcFunctions()) {
    pushDoor(doors, {
      id: `rpc:${fn}`, kind: 'browser_rpc', surface: fn, actions: [],
      inferred: { tables: [], writes: [], fields: [], external: [] },
    });
  }
  doors.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    schemaVersion: 1,
    generator: 'scripts/permission-map/collect.ts',
    generatorVersion: GENERATOR_VERSION,
    revision: revisionOf(options.revision),
    counts: doorCountsOf(doors),
    sources: {
      route: 'live Express stack via collectRuntimeRoutes()',
      webhook: 'live Express stack, webhook paths',
      command: 'commandRegistry.list()',
      flo_tool: 'agentOperations read and proposal tools',
      partner_operation: 'PARTNER_OPERATIONS',
      job: 'BACKGROUND_JOBS and CRON_SCHEDULES',
      browser_rpc: 'src/lib/db/firestore.ts lf_* RPC calls',
    },
    doors,
  };
}

export function pinnedMapOf(baseline: PermissionMapBaseline, actions: ActionDeclaration[]): PermissionMapPinned {
  return {
    schemaVersion: 1,
    comment: 'Pinned permission map. A new, removed or changed action, or a door that moves between actions, fails until a reviewer accepts it by name with npm run pins -- --accept-action <id>. Regenerating never accepts.',
    baselineRevision: baseline.revision,
    generatorVersion: GENERATOR_VERSION,
    counts: baseline.counts,
    doorsDigest: doorsDigest(baseline.doors),
    actions: pinnedActionsOf(actions),
  };
}

/**
 * The pinned snapshot after an ordinary regeneration: doors, counts and revision follow the
 * baseline, while existing action pins stay as they were until a reviewer accepts a changed or
 * removed action by name. A snapshot that does not exist yet is initialized from the current actions.
 */
export function nextPinnedMap(
  baseline: PermissionMapBaseline,
  actions: ActionDeclaration[],
  existing: PermissionMapPinned | undefined,
  accepted: (id: string) => boolean = () => false,
): PermissionMapPinned {
  const fresh = pinnedMapOf(baseline, actions);
  if (!existing) return fresh;
  const next = nextPinnedActions(existing.actions, pinnedActionsOf(actions), accepted);
  return { ...fresh, actions: next.actions };
}

/** Problems when the regenerated map differs from the committed snapshot. */
export function baselineProblems(committed: PermissionMapBaseline, generated: PermissionMapBaseline): string[] {
  const problems: string[] = [];
  if (committed.revision !== generated.revision) problems.push(`baseline revision changed: ${committed.revision} -> ${generated.revision}`);
  if (JSON.stringify(committed.counts) !== JSON.stringify(generated.counts)) {
    problems.push(`door counts changed: ${JSON.stringify(committed.counts)} -> ${JSON.stringify(generated.counts)}`);
  }
  const before = new Map(committed.doors.map(door => [door.id, door]));
  const now = new Map(generated.doors.map(door => [door.id, door]));
  for (const [id, door] of now) {
    const was = before.get(id);
    if (!was) problems.push(`new door: ${id}`);
    else if (canonicalDoor(was) !== canonicalDoor(door)) problems.push(`door changed: ${id}`);
  }
  for (const id of before.keys()) if (!now.has(id)) problems.push(`removed door: ${id}`);
  return problems.sort((a, b) => a.localeCompare(b));
}

function canonicalDoor(door: MapDoor): string {
  return JSON.stringify(door);
}

export function pinnedProblems(committed: PermissionMapPinned, generated: PermissionMapPinned): string[] {
  const problems: string[] = [];
  if (committed.baselineRevision !== generated.baselineRevision) problems.push('pinned baseline revision changed');
  if (committed.doorsDigest !== generated.doorsDigest) problems.push('pinned doors digest changed; regenerate the baseline after review');
  const before = new Map(committed.actions.map(action => [action.id, action]));
  const now = new Map(generated.actions.map(action => [action.id, action]));
  for (const [id, action] of now) {
    const was = before.get(id);
    if (!was) problems.push(`new action ${id}: npm run pins -- --accept-action ${id}`);
    else if (canonicalDeclarationAction(was) !== canonicalDeclarationAction(action)) {
      problems.push(`changed action ${id}: npm run pins -- --accept-action ${id}`);
    }
  }
  for (const id of before.keys()) if (!now.has(id)) problems.push(`removed action ${id}: npm run pins -- --accept-action ${id}`);
  return problems.sort((a, b) => a.localeCompare(b));
}

function canonicalDeclarationAction(action: PinnedActionLine): string {
  return JSON.stringify(action);
}

export function loadCommittedBaseline(): PermissionMapBaseline {
  return JSON.parse(fs.readFileSync(path.resolve(process.cwd(), BASELINE_FILE), 'utf8')) as PermissionMapBaseline;
}

export function loadCommittedPinned(): PermissionMapPinned {
  return JSON.parse(fs.readFileSync(path.resolve(process.cwd(), PINNED_FILE), 'utf8')) as PermissionMapPinned;
}

async function main(argv: string[]): Promise<void> {
  const write = argv.includes('--write');
  const check = argv.includes('--check') || !write;
  const revisionAt = argv.indexOf('--revision');
  const revision = revisionAt >= 0 ? argv[revisionAt + 1] : undefined;
  const baseline = await collectPermissionMap({ revision });
  const actions = allDeclaredActions();
  if (write) {
    const pinnedPath = path.resolve(process.cwd(), PINNED_FILE);
    const existing = fs.existsSync(pinnedPath)
      ? JSON.parse(fs.readFileSync(pinnedPath, 'utf8')) as PermissionMapPinned
      : undefined;
    const pinned = nextPinnedMap(baseline, actions, existing, pinExactNames(argv, '--accept-action'));
    fs.writeFileSync(path.resolve(process.cwd(), BASELINE_FILE), `${JSON.stringify(baseline, null, 2)}\n`);
    fs.writeFileSync(pinnedPath, `${JSON.stringify(pinned, null, 2)}\n`);
    console.log(`Wrote ${BASELINE_FILE} and ${PINNED_FILE} at revision ${baseline.revision}`);
    console.log(`Doors: ${JSON.stringify(baseline.counts)}`);
    console.log(`Actions: ${pinned.actions.length}`);
    return;
  }
  const pinned = pinnedMapOf(baseline, actions);
  if (check) {
    const problems = [
      ...baselineProblems(loadCommittedBaseline(), baseline),
      ...pinnedProblems(loadCommittedPinned(), pinned),
    ];
    if (problems.length) {
      console.error(problems.join('\n'));
      process.exitCode = 1;
      return;
    }
    console.log(`Permission map matches the pinned snapshot (${baseline.counts.total} doors, ${pinned.actions.length} actions).`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(() => process.exit(process.exitCode ?? 0), error => {
    console.error(error);
    process.exit(1);
  });
}

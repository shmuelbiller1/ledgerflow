/**
 * Brings the lists the security tests compare the code with up to date, and says what a person has to look at.
 *
 *   npm run pins                     adds what is new, drops what is gone, lists what changed
 *   npm run pins -- --accept-changed <name>…  also takes over the changed rules of these commands or entry points
 *   npm run pins -- --reviewed <name>…        after you read them: these reviewed entry points are still proven by their tests
 *   npm run pins -- --accept-action <id>…     after you read them: accept these new or changed action declarations by name
 *
 * A <name> is a command, or a part of an entry point's name such as a file. Nothing is accepted without one, and what was
 * accepted is printed.
 *
 * The tests stay the guard: a list is changed only by running this, and its lines are in the pull request for review.
 *  - src/tests/fixtures/registeredCommands.ts        every command and area
 *  - src/tests/fixtures/sec13PinnedCommandPolicy.ts  who may run each command
 *  - docs/security/authz-inventory.json              every way into the program, with authz-reviewed-coverage.json
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { byCodeUnit } from '../src/lib/codeUnitOrder';
import type { CommandDefinition } from '../src/server/commands/types';
import type { PinnedCommandPolicy } from '../src/tests/fixtures/sec13PinnedCommandPolicy';
import type { RecordedSurface, ReviewedCoverage, Surface } from '../src/tests/helpers/authzInventory';

/** What the pinned list says about a command: the same fields, left out when they are not set. */
export function policyOf(command: Pick<CommandDefinition<never, unknown>, 'scope' | 'roles' | 'apiKeyScope' | 'risk' | 'recentSignInSec' | 'peopleOnly' | 'apiKeyAllowed' | 'denyWorkspaceApiKey' | 'allowPlatformAdmin'>): PinnedCommandPolicy {
  return {
    scope: command.scope ?? 'workspace', roles: [...command.roles], apiKeyScope: command.apiKeyScope ?? '', risk: command.risk,
    ...(command.recentSignInSec !== undefined ? { recentSignInSec: command.recentSignInSec } : {}),
    ...(command.peopleOnly ? { peopleOnly: true } : {}),
    ...(command.apiKeyAllowed ? { apiKeyAllowed: true } : {}),
    ...(command.denyWorkspaceApiKey ? { denyWorkspaceApiKey: true } : {}),
    ...(command.allowPlatformAdmin ? { allowPlatformAdmin: true } : {}),
  };
}

type Accepts = (name: string) => boolean;
const nothing: Accepts = () => false;
/** The names after a flag. A flag without names accepts nothing. */
export function namedAfter(argv: readonly string[], flag: string): Accepts {
  const at = argv.indexOf(flag);
  if (at < 0) return nothing;
  const rest = argv.slice(at + 1), end = rest.findIndex(arg => arg.startsWith('--'));
  const names = end < 0 ? rest : rest.slice(0, end);
  return name => names.some(part => part.length > 3 && name.includes(part));
}

const canonical = (policy: PinnedCommandPolicy) => JSON.stringify(Object.entries(policy).filter(([, value]) => value !== undefined && value !== false).sort(([a], [b]) => (a < b ? -1 : 1)));

/** The pinned policies after this change. One that was there and is different now is kept as it was unless accepted. */
export function nextPolicies(pinned: Readonly<Record<string, PinnedCommandPolicy>>, actual: Readonly<Record<string, PinnedCommandPolicy>>, accepted: Accepts = nothing) {
  const added = Object.keys(actual).filter(name => !Object.hasOwn(pinned, name)).sort(byCodeUnit);
  const removed = Object.keys(pinned).filter(name => !Object.hasOwn(actual, name)).sort(byCodeUnit);
  const changed = Object.keys(actual).filter(name => Object.hasOwn(pinned, name) && canonical(pinned[name]) !== canonical(actual[name])).sort(byCodeUnit);
  const policies = Object.fromEntries(Object.keys(actual).sort(byCodeUnit).map(name => [name, changed.includes(name) && !accepted(name) ? pinned[name] : Object.hasOwn(pinned, name) && !changed.includes(name) ? pinned[name] : actual[name]]));
  return { policies, added, removed, changed };
}

/**
 * Entry points somebody reviewed, whose code is different now. `codeOnly`: who may use them and how is as it was, so
 * whoever read them again may say so (`--reviewed`). `rewrite`: the policy or the details changed, or it is gone; its
 * record is rewritten by hand.
 */
export function followReviews(reviews: ReviewedCoverage[], surfaces: Surface[], reviewed: Accepts = nothing): { reviews: ReviewedCoverage[]; codeOnly: string[]; rewrite: string[] } {
  const byId = new Map(surfaces.map(surface => [surface.id, surface]));
  const codeOnly: string[] = [], rewrite: string[] = [];
  const followed = reviews.map(review => {
    const surface = byId.get(review.id);
    if (!surface || surface.policy !== review.policy || !isDeepStrictEqual(surface.details, review.details)) { rewrite.push(review.id); return review; }
    if (surface.fingerprint === review.fingerprint) return review;
    if (reviewed(review.id)) return { ...review, fingerprint: surface.fingerprint };
    codeOnly.push(review.id);
    return review;
  });
  return { reviews: followed, codeOnly, rewrite };
}

/**
 * The recorded entry points after this change. One that is guarded in another way now (its policy or details, such as the
 * roles a route asks for) is kept as it was recorded, so the test stays red until somebody accepts it by name.
 */
export function nextSurfaces(recorded: readonly RecordedSurface[], current: readonly RecordedSurface[], accepted: Accepts = nothing) {
  const before = new Map(recorded.map(entry => [entry.id, entry]));
  const changed: Array<{ was: RecordedSurface; now: RecordedSurface; accepted: boolean }> = [];
  const entries = current.map(now => {
    const was = before.get(now.id);
    if (!was || (was.policy === now.policy && isDeepStrictEqual(was.details, now.details))) return now;
    changed.push({ was, now, accepted: accepted(now.id) });
    return accepted(now.id) ? now : was;
  });
  return { entries, changed };
}

const list = (names: string[]) => names.join(', ');

async function main() {
  const accepted = namedAfter(process.argv, '--accept-changed'), reviewed = namedAfter(process.argv, '--reviewed');
  const look: string[] = [];
  const write = (file: string, text: string) => {
    if (fs.readFileSync(file, 'utf8') === text) return;
    fs.writeFileSync(file, text);
    console.log(`updated ${file}`);
  };

  const { commandRegistry } = await import('../src/server/commands/defaultRegistry');
  const { PINNED_COMMAND_POLICY } = await import('../src/tests/fixtures/sec13PinnedCommandPolicy');
  const namesFile = 'src/tests/fixtures/registeredCommands.ts';
  let names = fs.readFileSync(namesFile, 'utf8');
  for (const [constant, values] of [['REGISTERED_COMMAND_NAMES', commandRegistry.names()], ['REGISTERED_COMMAND_AREAS', commandRegistry.areaNames()]] as const) {
    const pattern = new RegExp(`(export const ${constant}: readonly string\\[\\] = \\[\\n)[\\s\\S]*?(\\n\\];)`);
    if (!pattern.test(names)) throw new Error(`${namesFile} no longer has ${constant} as a list`);
    names = names.replace(pattern, (_all, start: string, end: string) => `${start}${values.map(value => `  '${value}',`).join('\n')}${end}`);
  }
  write(namesFile, names);

  const actual: Record<string, PinnedCommandPolicy> = Object.fromEntries(commandRegistry.list().map(command => [command.name, policyOf(command as never)]));
  const { policies, added, removed, changed } = nextPolicies(PINNED_COMMAND_POLICY, actual, accepted);
  const policyFile = 'src/tests/fixtures/sec13PinnedCommandPolicy.ts';
  const head = fs.readFileSync(policyFile, 'utf8').split('export const PINNED_COMMAND_POLICY')[0];
  write(policyFile, `${head}export const PINNED_COMMAND_POLICY: Readonly<Record<string, PinnedCommandPolicy>> = {\n${Object.entries(policies).map(([name, policy]) => `  ${JSON.stringify(name)}: ${JSON.stringify(policy)},`).join('\n')}\n};\n`);
  for (const name of added) look.push(`new command ${name}: ${actual[name].roles.join(', ')} may run it${actual[name].peopleOnly ? ', people only' : `, and an API key with ${actual[name].apiKeyScope}`}. Is that who should?`);
  if (removed.length) look.push(`commands that are gone: ${list(removed)}`);
  const difference = (what: string, name: string, was: unknown, now: unknown) => {
    const taken = accepted(name);
    look.push(`${what} ${taken ? 'changed, accepted' : 'changed and was NOT taken over'}: ${name}\n      was ${JSON.stringify(was)}\n      now ${JSON.stringify(now)}${taken ? '' : `\n      If you meant it: npm run pins -- --accept-changed "${name}"`}`);
  };
  for (const name of changed) difference('who may run a command', name, PINNED_COMMAND_POLICY[name], actual[name]);

  // Permission map: one line per action declaration with its hash and doors. Regenerating never accepts.
  const pinnedMapFile = 'docs/security/permission-map.pinned.json';
  if (fs.existsSync(pinnedMapFile)) {
    const { allDeclaredActions } = await import('../src/areas/platform/server/authz/declarations');
    const { pinnedActionsOf } = await import('./permission-map/collect');
    const { nextPinnedActions, pinExactNames } = await import('./permission-map/pin');
    const acceptAction = pinExactNames(process.argv, '--accept-action');
    const pinnedMap = JSON.parse(fs.readFileSync(pinnedMapFile, 'utf8')) as {
      actions: ReturnType<typeof pinnedActionsOf>; [key: string]: unknown;
    };
    const currentActions = pinnedActionsOf(allDeclaredActions().map(action => ({ ...action, doors: action.doors ?? [] })));
    const nextActions = nextPinnedActions(pinnedMap.actions, currentActions, acceptAction);
    write(pinnedMapFile, `${JSON.stringify({ ...pinnedMap, actions: nextActions.actions }, null, 2)}\n`);
    for (const id of nextActions.accepted) look.push(`action declaration accepted: ${id}`);
    for (const id of nextActions.added) look.push(`new action declaration ${id}: read what it allows and what it refuses`);
    for (const id of nextActions.removed) look.push(`action declaration removed ${id}: ${acceptAction(id) ? 'accepted' : `if you meant it: npm run pins -- --accept-action ${id}`}`);
    for (const id of nextActions.changed) {
      const was = pinnedMap.actions.find(line => line.id === id), now = currentActions.find(line => line.id === id);
      if (!acceptAction(id)) look.push(`action declaration changed and was NOT taken over: ${id}\n      was ${JSON.stringify(was)}\n      now ${JSON.stringify(now)}\n      If you meant it: npm run pins -- --accept-action ${id}`);
    }
  }

  const { AUTHZ_POLICIES, collectAuthzInventory, recordedSurface } = await import('../src/tests/helpers/authzInventory');
  const { collectRuntimeRoutes } = await import('../src/tests/helpers/authzRuntimeRoutes');
  const inventoryFile = 'docs/security/authz-inventory.json', coverageFile = 'docs/security/authz-reviewed-coverage.json';
  const inventory = JSON.parse(fs.readFileSync(inventoryFile, 'utf8')) as { entries: RecordedSurface[]; policies: unknown };
  const surfaces = collectAuthzInventory();
  const before = new Set(inventory.entries.map(entry => entry.id)), now = new Set(surfaces.map(surface => surface.id));
  // what a policy means is written there too; a new meaning is accepted like a new rule
  const samePolicies = isDeepStrictEqual(inventory.policies, AUTHZ_POLICIES), meaning = samePolicies || accepted('policies') ? AUTHZ_POLICIES : inventory.policies;
  if (!samePolicies) look.push(`what the policies mean (AUTHZ_POLICIES) changed${accepted('policies') ? ', accepted' : ' and was NOT taken over. If you meant it: npm run pins -- --accept-changed policies'}`);
  const next = nextSurfaces(inventory.entries, surfaces.map(recordedSurface), accepted);
  write(inventoryFile, `${JSON.stringify({ ...inventory, policies: meaning, entries: next.entries, runtimeRoutes: await collectRuntimeRoutes() }, null, 2)}\n`);
  const coverage = JSON.parse(fs.readFileSync(coverageFile, 'utf8')) as { entries: ReviewedCoverage[] };
  const { reviews, codeOnly, rewrite } = followReviews(coverage.entries, surfaces, reviewed);
  write(coverageFile, `${JSON.stringify({ ...coverage, entries: reviews }, null, 2)}\n`);
  const opened = [...now].filter(id => !before.has(id)), closed = [...before].filter(id => !now.has(id));
  for (const { was, now: is } of next.changed) difference('how an entry point is guarded', is.id, { policy: was.policy, ...was.details }, { policy: is.policy, ...is.details });
  const approved = reviews.filter((review, i) => review !== coverage.entries[i]).map(review => review.id);
  if (approved.length) look.push(`taken as read again because you named them:\n      ${approved.join('\n      ')}`);
  if (opened.length) look.push(`new ways in: ${list(opened)}. Does each check who is asking, and in which company?`);
  if (closed.length) look.push(`ways in that are gone: ${list(closed)}`);
  if (codeOnly.length) look.push(`the code behind reviewed entry points changed. Read the tests ${coverageFile} names for them; if they still prove it: npm run pins -- --reviewed <name>\n      ${codeOnly.join('\n      ')}`);
  if (rewrite.length) look.push(`reviewed entry points with other rules now, or gone: ${list(rewrite)}. Write what was reviewed again in ${coverageFile}`);

  console.log(look.length ? `Look at these before you push:\n${look.map(line => `  - ${line}`).join('\n')}` : 'The security lists are up to date.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });

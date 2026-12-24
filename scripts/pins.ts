/**
 * Brings the lists the security tests compare the code with up to date, and says what a person has to look at.
 *
 *   npm run pins                     adds what is new, drops what is gone, lists what changed
 *   npm run pins -- --accept-changed also takes over changed permissions of commands that were there before
 *   npm run pins -- --reviewed       after you read them: the reviewed entry points it named are still proven by their tests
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

const canonical = (policy: PinnedCommandPolicy) => JSON.stringify(Object.entries(policy).filter(([, value]) => value !== undefined && value !== false).sort(([a], [b]) => (a < b ? -1 : 1)));

/** The pinned policies after this change. One that was there and is different now is kept as it was unless accepted. */
export function nextPolicies(pinned: Readonly<Record<string, PinnedCommandPolicy>>, actual: Readonly<Record<string, PinnedCommandPolicy>>, acceptChanged = false) {
  const added = Object.keys(actual).filter(name => !Object.hasOwn(pinned, name)).sort();
  const removed = Object.keys(pinned).filter(name => !Object.hasOwn(actual, name)).sort();
  const changed = Object.keys(actual).filter(name => Object.hasOwn(pinned, name) && canonical(pinned[name]) !== canonical(actual[name])).sort();
  const policies = Object.fromEntries(Object.keys(actual).sort().map(name => [name, changed.includes(name) && !acceptChanged ? pinned[name] : Object.hasOwn(pinned, name) && !changed.includes(name) ? pinned[name] : actual[name]]));
  return { policies, added, removed, changed };
}

/**
 * Entry points somebody reviewed, whose code is different now. `codeOnly`: who may use them and how is as it was, so
 * whoever read them again may say so (`--reviewed`). `rewrite`: the policy or the details changed, or it is gone; its
 * record is rewritten by hand.
 */
export function followReviews(reviews: ReviewedCoverage[], surfaces: Surface[], reviewed = false): { reviews: ReviewedCoverage[]; codeOnly: string[]; rewrite: string[] } {
  const byId = new Map(surfaces.map(surface => [surface.id, surface]));
  const codeOnly: string[] = [], rewrite: string[] = [];
  const followed = reviews.map(review => {
    const surface = byId.get(review.id);
    if (!surface || surface.policy !== review.policy || !isDeepStrictEqual(surface.details, review.details)) { rewrite.push(review.id); return review; }
    if (surface.fingerprint === review.fingerprint) return review;
    codeOnly.push(review.id);
    return reviewed ? { ...review, fingerprint: surface.fingerprint } : review;
  });
  return { reviews: followed, codeOnly, rewrite };
}

const list = (names: string[]) => (names.length > 12 ? `${names.slice(0, 12).join(', ')} and ${names.length - 12} more` : names.join(', '));

async function main() {
  const acceptChanged = process.argv.includes('--accept-changed');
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
  const { policies, added, removed, changed } = nextPolicies(PINNED_COMMAND_POLICY, actual, acceptChanged);
  const policyFile = 'src/tests/fixtures/sec13PinnedCommandPolicy.ts';
  const head = fs.readFileSync(policyFile, 'utf8').split('export const PINNED_COMMAND_POLICY')[0];
  write(policyFile, `${head}export const PINNED_COMMAND_POLICY: Readonly<Record<string, PinnedCommandPolicy>> = {\n${Object.entries(policies).map(([name, policy]) => `  ${JSON.stringify(name)}: ${JSON.stringify(policy)},`).join('\n')}\n};\n`);
  for (const name of added) look.push(`new command ${name}: ${actual[name].roles.join(', ')} may run it${actual[name].peopleOnly ? ', people only' : `, and an API key with ${actual[name].apiKeyScope}`}. Is that who should?`);
  if (removed.length) look.push(`commands that are gone: ${list(removed)}`);
  for (const name of changed) {
    look.push(`who may run ${name} changed${acceptChanged ? '' : ' and was NOT taken over'}:\n      was ${JSON.stringify(PINNED_COMMAND_POLICY[name])}\n      now ${JSON.stringify(actual[name])}${acceptChanged ? '' : '\n      If you meant it: npm run pins -- --accept-changed'}`);
  }

  const { AUTHZ_POLICIES, collectAuthzInventory, recordedSurface } = await import('../src/tests/helpers/authzInventory');
  const { collectRuntimeRoutes } = await import('../src/tests/helpers/authzRuntimeRoutes');
  const inventoryFile = 'docs/security/authz-inventory.json', coverageFile = 'docs/security/authz-reviewed-coverage.json';
  const inventory = JSON.parse(fs.readFileSync(inventoryFile, 'utf8')) as { entries: RecordedSurface[] };
  const surfaces = collectAuthzInventory();
  const before = new Set(inventory.entries.map(entry => entry.id)), now = new Set(surfaces.map(surface => surface.id));
  write(inventoryFile, `${JSON.stringify({ ...inventory, policies: AUTHZ_POLICIES, entries: surfaces.map(recordedSurface), runtimeRoutes: await collectRuntimeRoutes() }, null, 2)}\n`);
  const coverage = JSON.parse(fs.readFileSync(coverageFile, 'utf8')) as { entries: ReviewedCoverage[] };
  const reviewed = process.argv.includes('--reviewed');
  const { reviews, codeOnly, rewrite } = followReviews(coverage.entries, surfaces, reviewed);
  write(coverageFile, `${JSON.stringify({ ...coverage, entries: reviews }, null, 2)}\n`);
  const opened = [...now].filter(id => !before.has(id)), closed = [...before].filter(id => !now.has(id));
  if (opened.length) look.push(`new ways in: ${list(opened)}. Does each check who is asking, and in which company?`);
  if (closed.length) look.push(`ways in that are gone: ${list(closed)}`);
  if (codeOnly.length && !reviewed) look.push(`the code behind reviewed entry points changed: ${list(codeOnly)}. Read the tests ${coverageFile} names for them; if they still prove it: npm run pins -- --reviewed`);
  if (rewrite.length) look.push(`reviewed entry points with other rules now, or gone: ${list(rewrite)}. Write what was reviewed again in ${coverageFile}`);

  console.log(look.length ? `Look at these before you push:\n${look.map(line => `  - ${line}`).join('\n')}` : 'The security lists are up to date.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });

/**
 * FLO-6: Flo's US sales tax lookup by customer reads the customer's saved address on the server, in the books the
 * tool is bound to. The model names the customer; it never types (or sees) the street address. Another workspace's
 * customer, a deleted one, one with no address or a non-US address are refused in words, never a guessed rate.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Firestore } from '../server/db/firestore';
import { customerTaxAddress, lookupUsSalesTaxForTool } from '../server/services/customerTaxAddress';
import { lookupUsSalesTaxInput } from '../server/services/assistantToolDefinitions';
import type { UsTaxQuery } from '../areas/tax/server/usTaxService';

const customers: Record<string, Record<string, unknown>> = {
  acme: { workspaceId: 'ws1', name: 'Acme Design', address: '301 W 2nd St\nAustin, TX 78701' },
  denver: { workspaceId: 'ws1', name: 'Mile High Co', address: '1437 Bannock St, Denver, Colorado 80202, USA' },
  bare: { workspaceId: 'ws1', name: 'No Address Ltd' },
  telaviv: { workspaceId: 'ws1', name: 'Herzl Cafe', address: '14 Herzl St, Tel Aviv\nIsrael' },
  nostate: { workspaceId: 'ws1', name: 'Somewhere Inc', address: '12 Main Street, Springfield' },
  gone: { workspaceId: 'ws1', name: 'Gone LLC', address: '1 Infinite Loop, Cupertino, CA 95014', deleted: true },
  other: { workspaceId: 'ws2', name: 'Other Books Co', address: '1 Main St, Boston, MA 02108' },
  // part 2: the customer's tax place (what the invoice's suggestion uses) gives the state
  placed: { workspaceId: 'ws1', name: 'Placed Inc', address: '500 Congress Ave, Austin 78701', metadata: { taxPlace: { country: 'US', state: 'tx' } } },
  legacy: { workspaceId: 'ws1', name: 'Legacy Co', address: '301 W 2nd St, Austin, TX 78701', metadata: { taxPlace: { country: 'US', region: 'TX' } } },
  clash: { workspaceId: 'ws1', name: 'Clash LLC', address: '301 W 2nd St, Austin, TX 78701', metadata: { taxPlace: { country: 'US', state: 'CA' } } },
  typo: { workspaceId: 'ws1', name: 'Typo Traders', address: '1 Infinite Loop, Cupertino, CA 95014', metadata: { taxPlace: { country: 'US', state: 'TEX' } } },
  israeli: { workspaceId: 'ws1', name: 'Eilat Imports', address: '301 W 2nd St, Austin, TX 78701', metadata: { taxPlace: { country: 'IL', city: 'Eilat' } } },
};
const reads: string[] = [];
const books = {
  collection: (name: string) => ({
    doc: (id: string) => ({
      get: async () => {
        reads.push(`${name}/${id}`);
        const data = name === 'customers' ? customers[id] : undefined;
        return { id, exists: Boolean(data), data: () => data };
      },
    }),
  }),
} as unknown as Firestore;

const asked: UsTaxQuery[] = [];
const lookup = async (q: UsTaxQuery) => { asked.push(q); return { ok: true as const, rate: 0.0825, route: 'free' }; };

test('FLO-6: by customer — the saved address and its state go to the tax service; the model gets the customer, not the address', async () => {
  asked.length = 0;
  const answer = await lookupUsSalesTaxForTool(books, 'ws1', lookupUsSalesTaxInput.parse({ customerId: 'acme', date: '2026-12-01', code: 'grocery' }), lookup);
  assert.deepEqual(asked, [{ state: 'TX', address: '301 W 2nd St Austin, TX 78701', date: '2026-12-01', code: 'grocery' }]);
  assert.deepEqual(answer, { ok: true, rate: 0.0825, route: 'free', customer: { id: 'acme', name: 'Acme Design' }, state: 'TX', addressFrom: "the customer's saved billing address" });
  assert.doesNotMatch(JSON.stringify(answer), /W 2nd St|78701/, 'the street address is not handed to the model');
  const spelled = await customerTaxAddress(books, 'ws1', 'denver');
  assert.deepEqual(spelled.ok && [spelled.state, spelled.addressKind], ['CO', 'billing'], 'a spelled-out state and a USA line');
});

test('FLO-6: another workspace\'s customer, a deleted one or a made-up id are not found; nothing is asked of the tax service', async () => {
  asked.length = 0;
  for (const id of ['other', 'gone', 'nobody']) {
    await assert.rejects(lookupUsSalesTaxForTool(books, 'ws1', { customerId: id }, lookup), (e: Error & { status?: number; code?: string }) =>
      e.message === 'No such customer in these books' && e.status === 404 && e.code === 'NOT_FOUND');
  }
  await assert.rejects(customerTaxAddress(books, 'ws1', 'customers/acme'), /slash/);
  assert.deepEqual(asked, []);
});

test('FLO-6: no saved address, a foreign one or one without a state — refused in words, never a guessed rate', async () => {
  asked.length = 0;
  const bare = await lookupUsSalesTaxForTool(books, 'ws1', { customerId: 'bare' }, lookup);
  assert.deepEqual([bare.ok, (bare as { reason: string }).reason], [false, 'no-address']);
  assert.match((bare as { message: string }).message, /No Address Ltd has no saved address\. Ask for the address.*never guess a rate/);
  const abroad = await lookupUsSalesTaxForTool(books, 'ws1', { customerId: 'telaviv' }, lookup);
  assert.match((abroad as { message: string }).message, /Herzl Cafe's saved address cannot be used for US sales tax: it is outside the United States/);
  const nostate = await lookupUsSalesTaxForTool(books, 'ws1', { customerId: 'nostate' }, lookup);
  assert.match((nostate as { message: string }).message, /it has no US state/);
  assert.deepEqual(asked, [], 'a refusal never reaches OpenTaxRate');
});

test('FLO-6: a typed address still works; a customer and a typed address together are refused', async () => {
  asked.length = 0;
  await lookupUsSalesTaxForTool(books, 'ws1', lookupUsSalesTaxInput.parse({ state: 'tx', address: '301  W 2nd St,  Austin, TX 78701' }), lookup);
  assert.deepEqual(asked, [{ state: 'TX', address: '301 W 2nd St, Austin, TX 78701' }]);
  assert.equal(lookupUsSalesTaxInput.safeParse({ customerId: 'acme', state: 'TX', address: '301 W 2nd St, Austin, TX 78701' }).success, false);
  assert.equal(lookupUsSalesTaxInput.safeParse({ customerId: 'acme', address: '301 W 2nd St, Austin, TX 78701' }).success, false);
  assert.equal(lookupUsSalesTaxInput.safeParse({ state: 'TX' }).success, false);
  assert.equal(lookupUsSalesTaxInput.safeParse({}).success, false);
  assert.equal(lookupUsSalesTaxInput.safeParse({ customerId: 'customers/acme' }).success, false);
  assert.equal(lookupUsSalesTaxInput.safeParse({ customerId: 'acme', apiKey: 'x' }).success, false);
});

test('FLO-6: the tool door uses the books the sandbox is bound to and the tool is offered with customerId', () => {
  const routes = readFileSync(new URL('../server/routes/sandboxRoutes.ts', import.meta.url), 'utf8');
  const operations = readFileSync(new URL('../server/services/agentOperations.ts', import.meta.url), 'utf8');
  assert.match(routes, /executeAgentRead\(caller, \{ live, books, workspaceId, sandboxId \}, tool, input/);
  assert.match(operations, /case 'lookup_us_sales_tax': \{[\s\S]*?lookupUsSalesTaxForTool\(books, workspaceId, parse\(lookupUsSalesTaxInput, input\), q => lookupUsSalesTaxFor\(q, user\.uid\)\)/);
  const tools = JSON.parse(readFileSync(new URL('../../assistant/tools.json', import.meta.url), 'utf8')) as { functionDeclarations: Array<{ name: string; description: string; parametersJsonSchema: { properties: Record<string, unknown>; required?: string[] } }> };
  const tax = tools.functionDeclarations.find(t => t.name === 'lookup_us_sales_tax')!;
  assert.ok(tax.parametersJsonSchema.properties.customerId);
  assert.equal(tax.parametersJsonSchema.required, undefined);
  assert.match(tax.description, /customerId: the server reads the customer's saved address/);
});

test('FLO-6 part 2: the tax place gives the state; an address and a tax place that disagree, or a foreign tax place, are refused', async () => {
  asked.length = 0;
  const placed = await customerTaxAddress(books, 'ws1', 'placed');
  assert.deepEqual(placed.ok && [placed.state, placed.stateFrom], ['TX', 'tax place'], 'an address with no state line is used with the tax place\'s state');
  const legacy = await customerTaxAddress(books, 'ws1', 'legacy');
  assert.deepEqual(legacy.ok && [legacy.state, legacy.stateFrom], ['TX', 'tax place'], 'the legacy region alias');
  const acme = await customerTaxAddress(books, 'ws1', 'acme');
  assert.deepEqual(acme.ok && acme.stateFrom, 'address', 'no tax place: the address\'s state, as before');
  const clash = await lookupUsSalesTaxForTool(books, 'ws1', { customerId: 'clash' }, lookup);
  assert.deepEqual([clash.ok, (clash as { reason: string }).reason], [false, 'address-place-conflict']);
  assert.match((clash as { message: string }).message, /Clash LLC's saved address is in TX but its tax place is CA\. Ask the person which is right.*never guess a rate/);
  const israeli = await lookupUsSalesTaxForTool(books, 'ws1', { customerId: 'israeli' }, lookup);
  assert.deepEqual([israeli.ok, (israeli as { reason: string }).reason], [false, 'not-us-customer']);
  assert.match((israeli as { message: string }).message, /Eilat Imports's tax place is IL, not the United States/);
  const typo = await lookupUsSalesTaxForTool(books, 'ws1', { customerId: 'typo' }, lookup);
  assert.deepEqual([typo.ok, (typo as { reason: string }).reason], [false, 'invalid-tax-place'], 'review: an unrecognised tax-place state is refused, not replaced by the address state (CA)');
  assert.match((typo as { message: string }).message, /Typo Traders's tax place state "TEX" is not a US state code/);
  assert.deepEqual(asked, [], 'a refusal never reaches OpenTaxRate');
  await lookupUsSalesTaxForTool(books, 'ws1', { customerId: 'placed', date: '2026-12-01' }, lookup);
  assert.deepEqual(asked, [{ state: 'TX', address: '500 Congress Ave, Austin 78701', date: '2026-12-01' }]);
});

test('FLO-6 part 2: the invoice screen names the customer; the street address is no longer sent from the browser', () => {
  const hook = readFileSync(new URL('../hooks/useAddressRate.ts', import.meta.url), 'utf8');
  assert.match(hook, /new URLSearchParams\(\{ workspaceId, customerId,/);
  assert.doesNotMatch(hook, /address: street|address:\s*address/, 'no street address in the query');
  const route = readFileSync(new URL('../server/routes/externalDataRoutes.ts', import.meta.url), 'utf8');
  assert.match(route, /await validateWorkspaceMember\(getDb\(\), workspaceId, user\);[\s\S]*?lookupUsSalesTaxForTool\(getDb\(\), workspaceId, \{ customerId/);
});

test('FLO-6 part 2: Flo is told to price an invoice\'s US sales tax by customerId and item taxability, never a typed address or a guess', async () => {
  const { ASSISTANT_SYSTEM_PROMPT } = await import('../../assistant/systemPrompt.generated');
  assert.match(ASSISTANT_SYSTEM_PROMPT, /\*\*US sales tax on an invoice\.\*\* Call `lookup_us_sales_tax` with the invoice's `customerId`[^\n]*never guess a rate\./);
  // review: the general rate is for fully taxed goods; an item's code and taxability.rate, else ask
  assert.match(ASSISTANT_SYSTEM_PROMPT, /The general `rate` is for fully taxed goods only\. When a line's item has a taxability code, pass it as `code` and use `taxability\.rate`\./);
  assert.match(ASSISTANT_SYSTEM_PROMPT, /exemption certificate[^\n]*ask instead of putting a rate on the draft/);
  assert.equal(ASSISTANT_SYSTEM_PROMPT, readFileSync(new URL('../../assistant/SYSTEM_PROMPT.md', import.meta.url), 'utf8'), 'generated from the prompt file');
});

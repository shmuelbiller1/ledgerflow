import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { labelsNamedIn, labelThatDiffers } from '../lib/labelsInText';
import type { DimensionNode } from '../model/ledger';

const node = (dimensionId: string, id: string, description: string, extra: Partial<DimensionNode> = {}): DimensionNode => ({ id, dimensionId, description, ...extra });
const nodes = [
  node('site', 'HBR', 'Harbour Shop', { aliases: ['12 Quay Road'] }), node('site', 'HB2', 'Harbour'), node('site', 'OLD', 'Old Mill', { status: 'archived' }),
  node('vehicle', 'V7', 'Van 7'), node('vehicle', '101', '101'), node('client', 'C-NORTH', 'Northwind'), node('site', 'TLV', 'חנות הנמל'),
];
const named = (content: string, except?: string) => labelsNamedIn(content, nodes, [{ id: 'site', name: 'Location', label: 'Site' }], except).map(label => `${label.dimension}: ${label.value}`);

describe('labels a document names', () => {
  for (const [what, content, expected, except] of [
    ['by name, in any case and spacing', 'Repairs at HARBOUR\n  shop, May', ['Site: Harbour Shop']],
    ['by alias', 'Deliver to: 12 Quay Road.', ['Site: Harbour Shop']],
    ['by code', 'Ref HBR', ['Site: Harbour Shop']],
    ['a label with no saved name shows its id', 'Fuel for van 7', ['vehicle: Van 7']],
    ['in Hebrew', 'עבודה: חנות הנמל', ['Site: חנות הנמל']],
    ['not inside another word', 'Harbourside, Harboured, chbr', []],
    ['not a bare number or a two-letter code', 'Room 101, V7', []],
    ['not an archived value', 'Old Mill', []],
    ['not when two values of one label are named', 'Harbour Shop and Harbour', []],
    ["not from the supplier's own name", 'Northwind, invoice 4', [], 'Northwind'],
    ['nothing in an empty text', '', []],
  ] as Array<[string, string, string[], string?]>) {
    it(what, () => assert.deepEqual(named(content, except), expected));
  }

  it('a name with signs in it is read as plain text', () => {
    assert.deepEqual(labelsNamedIn('Job A+B (north)', [node('job', 'j1', 'A+B (north)')], []).map(label => label.valueId), ['j1']);
  });
});

describe('a record on another label', () => {
  const file = labelsNamedIn('Harbour Shop', nodes, []);
  const differs = (record: Record<string, unknown>) => labelThatDiffers(record, file, nodes)?.value;
  it('is told by its lines or its own label, saved as a code or a name', () => {
    assert.equal(differs({ splits: [{ dimensions: { site: 'HB2' } }] }), 'Harbour');
    assert.equal(differs({ dimensions: { site: 'old mill' } }), 'Old Mill');
    assert.equal(differs({ dimensions: { site: 'Gone value' } }), 'gone value');
  });
  it('is not told when a line has the same value, or it has no such label', () => {
    assert.equal(differs({ splits: [{ dimensions: { site: 'HB2' } }, { dimensions: { site: 'harbour shop' } }] }), undefined);
    assert.equal(differs({ splits: [{ dimensions: { vehicle: 'V7' } }, null] }), undefined);
    assert.equal(differs({ dimensions: { site: 'Unassigned' } }), undefined);
  });
});

/**
 * Data-first Path B starting points for a multi-entity workspace.
 * These are safe structural defaults, not tax or accounting advice: no jurisdiction, registration,
 * tax rate, or auto-rule is fabricated. Owners must add each entity's real tax identity/facts before posting.
 */
export interface MultiEntityBlueprint {
  id: 'real_estate_group' | 'multi_brand_commerce' | 'regional_distributor';
  title: string;
  description: string;
  axes: Array<{ id: string; name: string; isWorld?: boolean; role: 'informational' | 'attributed' | 'self-balancing' }>;
  nodes: Array<{ id: string; dimensionId: string; description: string }>;
  setupNotes: string[];
}

type AxisRole = MultiEntityBlueprint['axes'][number]['role'];
const legalEntityAxis = { id: 'world', name: 'Legal entity', isWorld: true, role: 'self-balancing' as const };
const axis = (id: string, name: string, role: AxisRole) => ({ id, name, role });
const node = (id: string, dimensionId: string, description: string) => ({ id, dimensionId, description });
const firstEntityNode = node('entity-1', 'world', 'Replace with the first legal entity');

export const MULTI_ENTITY_BLUEPRINTS: readonly MultiEntityBlueprint[] = [
  {
    id: 'real_estate_group',
    title: 'Real estate group',
    description: 'One workspace for multiple legal entities, properties, and operating locations.',
    axes: [legalEntityAxis, axis('property', 'Property', 'self-balancing'), axis('location', 'Location', 'informational')],
    nodes: [
      firstEntityNode,
      node('property-1', 'property', 'Replace with the first property'),
      node('location-1', 'location', 'Replace with the first operating location'),
    ],
    setupNotes: ['Replace all sample values before posting.', 'Attach the actual tax profile and legal-entity profile to each world value.', 'Confirm clearing accounts and period policy before enabling strict posting.'],
  },
  {
    id: 'multi_brand_commerce',
    title: 'Multi-brand commerce',
    description: 'Separate brand reporting, with optional legal-entity and sales-channel dimensions.',
    axes: [legalEntityAxis, axis('brand', 'Brand', 'attributed'), axis('channel', 'Sales channel', 'informational')],
    nodes: [
      firstEntityNode,
      node('brand-1', 'brand', 'Replace with the first brand'),
      node('direct', 'channel', 'Direct sales'),
      node('marketplace', 'channel', 'Marketplace sales'),
    ],
    setupNotes: ['A brand is a reporting axis, not automatically a separate legal entity.', 'Attach each actual tax profile to its world value; do not infer nexus from a channel.', 'Review marketplace collection and tax treatment with a qualified tax professional.'],
  },
  {
    id: 'regional_distributor',
    title: 'Regional distributor',
    description: 'Track legal entities, regions, and warehouses in one configurable workspace.',
    axes: [legalEntityAxis, axis('region', 'Region', 'attributed'), axis('warehouse', 'Warehouse', 'informational')],
    nodes: [
      firstEntityNode,
      node('region-1', 'region', 'Replace with the first operating region'),
      node('warehouse-1', 'warehouse', 'Replace with the first warehouse'),
    ],
    setupNotes: ['Replace all sample values before posting.', 'Set up inventory locations and warehouse controls separately; this preset only creates reporting dimensions.', 'Attach each entity’s actual legal and tax profile to its world value.'],
  },
] as const;

export function getMultiEntityBlueprint(id: string): MultiEntityBlueprint | undefined {
  return MULTI_ENTITY_BLUEPRINTS.find(blueprint => blueprint.id === id);
}

/** Return command-ready input objects; callers still execute and confirm each normal workspace command. */
export function multiEntityBlueprintInputs(blueprint: MultiEntityBlueprint) {
  return {
    dimensions: blueprint.axes.map((blueprintAxis, sortOrder) => ({ ...blueprintAxis, sortOrder })),
    nodes: blueprint.nodes.map(blueprintNode => ({ node: { ...blueprintNode, status: 'active' as const }, createOnly: true as const })),
  };
}

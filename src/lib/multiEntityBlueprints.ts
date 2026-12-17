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

export const MULTI_ENTITY_BLUEPRINTS: readonly MultiEntityBlueprint[] = [
  {
    id: 'real_estate_group',
    title: 'Real estate group',
    description: 'One workspace for multiple legal entities, properties, and operating locations.',
    axes: [
      { id: 'world', name: 'Legal entity', isWorld: true, role: 'self-balancing' },
      { id: 'property', name: 'Property', role: 'self-balancing' },
      { id: 'location', name: 'Location', role: 'informational' },
    ],
    nodes: [
      { id: 'entity-1', dimensionId: 'world', description: 'Replace with the first legal entity' },
      { id: 'property-1', dimensionId: 'property', description: 'Replace with the first property' },
      { id: 'location-1', dimensionId: 'location', description: 'Replace with the first operating location' },
    ],
    setupNotes: ['Replace all sample values before posting.', 'Attach the actual tax profile and legal-entity profile to each world value.', 'Confirm clearing accounts and period policy before enabling strict posting.'],
  },
  {
    id: 'multi_brand_commerce',
    title: 'Multi-brand commerce',
    description: 'Separate brand reporting, with optional legal-entity and sales-channel dimensions.',
    axes: [
      { id: 'world', name: 'Legal entity', isWorld: true, role: 'self-balancing' },
      { id: 'brand', name: 'Brand', role: 'attributed' },
      { id: 'channel', name: 'Sales channel', role: 'informational' },
    ],
    nodes: [
      { id: 'entity-1', dimensionId: 'world', description: 'Replace with the first legal entity' },
      { id: 'brand-1', dimensionId: 'brand', description: 'Replace with the first brand' },
      { id: 'direct', dimensionId: 'channel', description: 'Direct sales' },
      { id: 'marketplace', dimensionId: 'channel', description: 'Marketplace sales' },
    ],
    setupNotes: ['A brand is a reporting axis, not automatically a separate legal entity.', 'Attach each actual tax profile to its world value; do not infer nexus from a channel.', 'Review marketplace collection and tax treatment with a qualified tax professional.'],
  },
  {
    id: 'regional_distributor',
    title: 'Regional distributor',
    description: 'Track legal entities, regions, and warehouses in one configurable workspace.',
    axes: [
      { id: 'world', name: 'Legal entity', isWorld: true, role: 'self-balancing' },
      { id: 'region', name: 'Region', role: 'attributed' },
      { id: 'warehouse', name: 'Warehouse', role: 'informational' },
    ],
    nodes: [
      { id: 'entity-1', dimensionId: 'world', description: 'Replace with the first legal entity' },
      { id: 'region-1', dimensionId: 'region', description: 'Replace with the first operating region' },
      { id: 'warehouse-1', dimensionId: 'warehouse', description: 'Replace with the first warehouse' },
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
    dimensions: blueprint.axes.map((axis, sortOrder) => ({ ...axis, sortOrder })),
    nodes: blueprint.nodes.map(node => ({ node: { ...node, status: 'active' as const }, createOnly: true as const })),
  };
}

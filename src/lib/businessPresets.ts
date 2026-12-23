import type { DimensionDefinition } from '../types';
import { labelRole, withLabelRole } from './labelRoles';

export interface BusinessPreset {
  id: string;
  name: string;
  /** the labels it suggests; the person ticks or unticks every one of them */
  labels: DimensionDefinition[];
  /** listed under "More kinds of business" */
  more?: true;
}

/**
 * The kinds of business a person can tick, as many as fit. IDs are existing chart-template IDs. A kind only fills in
 * suggestions: whether the books hold several companies, brands or places is asked for on its own, for every kind.
 */
export const BUSINESS_PRESETS: BusinessPreset[] = [
  { id: 'retail', name: 'Shop', labels: [{ id: 'location', name: 'Location' }] },
  { id: 'multi_brand_ecommerce', name: 'Online store', labels: [{ id: 'brand', name: 'Brand' }, { id: 'location', name: 'Fulfilment location' }] },
  { id: 'hospitality', name: 'Restaurant or café', labels: [{ id: 'location', name: 'Location' }] },
  { id: 'service', name: 'Services', labels: [{ id: 'client', name: 'Client' }, { id: 'project', name: 'Project' }] },
  { id: 'creative', name: 'Freelancer', labels: [{ id: 'client', name: 'Client' }, { id: 'project', name: 'Project' }] },
  { id: 'software_agency', name: 'Agency', labels: [{ id: 'client', name: 'Client' }, { id: 'project', name: 'Project' }] },
  { id: 'construction', name: 'Construction', labels: [{ id: 'project', name: 'Project' }, { id: 'cost_code', name: 'Cost code' }] },
  { id: 'manufacturing', name: 'Manufacturing', labels: [{ id: 'location', name: 'Location' }, { id: 'department', name: 'Department' }] },
  { id: 'regional_distributor', name: 'Wholesale and distribution', labels: [{ id: 'region', name: 'Region' }, { id: 'location', name: 'Warehouse' }] },
  { id: 'logistics', name: 'Transport and delivery', labels: [{ id: 'vehicle', name: 'Vehicle' }] },
  { id: 'nonprofit', name: 'Non-profit', labels: withLabelRole([{ id: 'fund', name: 'Fund' }, { id: 'program', name: 'Program' }], 'fund', 'self-balancing') },
  { id: 'realestate', name: 'Real estate', labels: withLabelRole([{ id: 'property', name: 'Property' }], 'property', 'self-balancing') },
  { id: 'healthcare', name: 'Clinic or practice', labels: [{ id: 'location', name: 'Location' }], more: true },
  { id: 'agriculture', name: 'Farming', labels: [{ id: 'location', name: 'Location' }], more: true },
  { id: 'automotive', name: 'Vehicle repair', labels: [{ id: 'location', name: 'Location' }], more: true },
  { id: 'saas', name: 'Software subscriptions', labels: [{ id: 'department', name: 'Department' }], more: true },
  { id: 'subscription_box', name: 'Subscription boxes', labels: [{ id: 'channel', name: 'Sales channel' }], more: true },
  { id: 'import_export', name: 'Import and export', labels: [{ id: 'region', name: 'Region' }], more: true },
  { id: 'franchise', name: 'Franchise', labels: [{ id: 'location', name: 'Location' }], more: true },
  { id: 'renewable_energy', name: 'Renewable energy', labels: [{ id: 'project', name: 'Project' }], more: true },
  { id: 'holding_company', name: 'Group of companies', labels: withLabelRole([{ id: 'world', name: 'Company', isWorld: true }], 'world', 'self-balancing'), more: true },
  { id: 'private_equity', name: 'Investment fund', labels: withLabelRole([{ id: 'fund', name: 'Fund' }], 'fund', 'self-balancing'), more: true },
  { id: 'personal', name: 'Personal or household', labels: [], more: true },
  { id: 'general', name: 'Something else', labels: [] },
];

/** What a person can want separate numbers for, whatever the business does. Their own words can be added to it. */
export const LABEL_CHOICES: ReadonlyArray<DimensionDefinition & { id: LabelChoiceId }> = [
  { id: 'world', name: 'Company', isWorld: true, role: 'self-balancing' },
  { id: 'location', name: 'Location' },
  { id: 'department', name: 'Department' },
  { id: 'project', name: 'Project' },
  { id: 'client', name: 'Client' },
  { id: 'brand', name: 'Brand' },
  { id: 'channel', name: 'Sales channel' },
  { id: 'region', name: 'Region' },
  { id: 'vehicle', name: 'Vehicle' },
  { id: 'property', name: 'Property' },
  { id: 'fund', name: 'Fund', role: 'self-balancing' },
  { id: 'program', name: 'Program' },
  { id: 'cost_code', name: 'Cost code' },
];
export type LabelChoiceId = 'world' | 'location' | 'department' | 'project' | 'client' | 'brand' | 'channel' | 'region' | 'vehicle'
  | 'property' | 'fund' | 'program' | 'cost_code';

export const presetForBusiness = (id: string | undefined) => BUSINESS_PRESETS.find(p => p.id === id);

/**
 * The labels the ticked kinds suggest, each once. Two kinds may call the same label differently (Warehouse, Location):
 * then its general name is used, so nobody's stock sits under a word from another trade.
 */
export function suggestedLabels(kinds: readonly string[]): DimensionDefinition[] {
  const byId = new Map<string, DimensionDefinition>();
  for (const label of kinds.flatMap(kind => presetForBusiness(kind)?.labels || [])) {
    const before = byId.get(label.id);
    if (!before) { byId.set(label.id, label); continue; }
    const name = before.name === label.name ? label.name : LABEL_CHOICES.find(choice => choice.id === label.id)?.name || before.name;
    const role = labelRole(before) === 'informational' ? label.role : before.role;
    byId.set(label.id, { ...before, name, ...(role ? { role } : {}) });
  }
  return [...byId.values()];
}

/** Add only missing label definitions; never rename a custom label or silently alter an existing role. */
export function addMissingLabels(existing: DimensionDefinition[] | undefined, labels: readonly DimensionDefinition[]): DimensionDefinition[] {
  const kept = existing || [];
  const ids = new Set(kept.map(d => d.id));
  return [...kept, ...labels.filter(d => !ids.has(d.id))];
}

export const presetDimensions = (existing: DimensionDefinition[] | undefined, businessType: string) =>
  addMissingLabels(existing, suggestedLabels([businessType]));

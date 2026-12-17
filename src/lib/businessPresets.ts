import type { DimensionDefinition } from '../types';
import { withLabelRole } from './labelRoles';

/** IDs are existing chart-template IDs, not a new persisted schema. */
export const BUSINESS_PRESETS: Array<{ id: string; name: string; labels: DimensionDefinition[] }> = [
  { id: 'retail', name: 'Shop', labels: [{ id: 'location', name: 'Location' }] },
  { id: 'service', name: 'Services', labels: [{ id: 'client', name: 'Client' }, { id: 'project', name: 'Project' }] },
  { id: 'realestate', name: 'Real estate group', labels: withLabelRole(withLabelRole([{ id: 'world', name: 'Legal entity', isWorld: true }, { id: 'property', name: 'Property' }, { id: 'location', name: 'Location' }], 'world', 'self-balancing'), 'property', 'self-balancing') },
  { id: 'multi_brand_ecommerce', name: 'Multi-brand e-commerce', labels: withLabelRole([{ id: 'world', name: 'Legal entity', isWorld: true }, { id: 'brand', name: 'Brand' }, { id: 'location', name: 'Fulfilment location' }], 'world', 'self-balancing') },
  { id: 'regional_distributor', name: 'Regional distributor', labels: withLabelRole([{ id: 'world', name: 'Legal entity', isWorld: true }, { id: 'region', name: 'Region' }, { id: 'location', name: 'Warehouse' }, { id: 'customer', name: 'Customer' }], 'world', 'self-balancing') },
  { id: 'construction', name: 'Construction', labels: [{ id: 'project', name: 'Project' }, { id: 'cost_code', name: 'Cost code' }] },
  { id: 'nonprofit', name: 'Non-profit', labels: withLabelRole([{ id: 'fund', name: 'Fund' }, { id: 'program', name: 'Program' }], 'fund', 'self-balancing') },
  { id: 'creative', name: 'Freelancer', labels: [{ id: 'client', name: 'Client' }, { id: 'project', name: 'Project' }] },
  { id: 'software_agency', name: 'Agency', labels: [{ id: 'client', name: 'Client' }, { id: 'project', name: 'Project' }] },
];

export const presetForBusiness = (id: string | undefined) => BUSINESS_PRESETS.find(p => p.id === id);

/** Add only missing label definitions; never rename a custom label or silently alter an existing role. */
export function presetDimensions(existing: DimensionDefinition[] | undefined, businessType: string): DimensionDefinition[] {
  const kept = existing || [];
  const ids = new Set(kept.map(d => d.id));
  return [...kept, ...(presetForBusiness(businessType)?.labels || []).filter(d => !ids.has(d.id))];
}

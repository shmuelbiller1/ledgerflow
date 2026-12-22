import { z } from 'zod';
import { LOGO_DATA_URL, MAX_LOGO_BYTES } from './brandingConstants';

export const TAX_ID_KINDS = ['vat', 'company', 'tax', 'other'] as const;
export type TaxIdKind = (typeof TAX_ID_KINDS)[number];

export const TAX_ID_KIND_LABELS: Record<TaxIdKind, { en: string; he: string }> = {
  vat: { en: 'VAT number', he: 'מספר מע"מ' },
  company: { en: 'Company registry', he: 'מספר רישום חברה' },
  tax: { en: 'Tax ID', he: 'מספר מס' },
  other: { en: 'Other', he: 'אחר' },
};

export interface EntityTaxId {
  country: string;
  kind: TaxIdKind;
  value: string;
}

export interface EntityAddress {
  line1: string;
  line2?: string;
  city?: string;
  region?: string;
  postalCode?: string;
  country?: string;
}

export interface EntityProfile {
  parentEntityKey?: string;
  parentCompanyWorkspaceId?: string;
  legalName?: string;
  taxIds?: EntityTaxId[];
  address?: EntityAddress;
  logoDataUrl?: string;
}

export interface EntityProfiles {
  books?: EntityProfile;
  labels?: Record<string, EntityProfile>;
}

export const MAX_ENTITY_PROFILES = 100;
export const MAX_TAX_IDS = 10;
export const MAX_TOTAL_LOGO_BYTES = 512 * 1024;

const ISO2 = /^[A-Z]{2}$/;

const taxIdSchema = z.object({
  country: z.string().trim().regex(ISO2, 'A tax id needs the issuing country as two uppercase letters (e.g. IL, US).'),
  kind: z.enum(TAX_ID_KINDS),
  value: z.string().trim().min(1).max(64),
});

const addressSchema = z.object({
  line1: z.string().trim().min(1, 'An address needs a street line (line 1). To remove the address, empty all its lines.').max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().max(100).optional(),
  region: z.string().trim().max(100).optional(),
  postalCode: z.string().trim().max(40).optional(),
  country: z.string().trim().max(100).optional(),
});

const profileSchema = z.object({
  parentEntityKey: z.string().trim().max(200).optional(),
  parentCompanyWorkspaceId: z.string().trim().max(200).optional(),
  legalName: z.string().trim().max(200).optional(),
  taxIds: z.array(taxIdSchema).max(MAX_TAX_IDS, `An entity may hold at most ${MAX_TAX_IDS} tax ids.`).optional(),
  address: addressSchema.optional(),
  logoDataUrl: z
    .string()
    .max(Math.ceil(MAX_LOGO_BYTES * 4 / 3) + 40)
    .regex(LOGO_DATA_URL, 'The logo must be a PNG or JPEG image')
    .optional()
    .or(z.literal('')),
});

const formText = (max: number) => z.string().max(max).optional();
const formProfileSchema = z.object({
  parentEntityKey: formText(200),
  parentCompanyWorkspaceId: formText(200),
  legalName: formText(400),
  taxIds: z.array(z.object({ country: z.string().max(10), kind: z.enum(TAX_ID_KINDS), value: z.string().max(128) })).max(50).optional(),
  address: z.object({ line1: formText(400), line2: formText(400), city: formText(200), region: formText(200), postalCode: formText(80), country: formText(200) }).optional(),
  logoDataUrl: z.string().max(Math.ceil(MAX_LOGO_BYTES * 4 / 3) + 40).optional(),
});

const LABEL_KEY = /^[^:\s][^:]*:\S.*$/;

const profilesSchema = z.object({
  books: profileSchema.optional(),
  labels: z.record(z.string().min(1).max(200), profileSchema).optional(),
});

function compactProfile(profile: EntityProfile): EntityProfile | undefined {
  const out: EntityProfile = {};
  if (profile.parentEntityKey?.trim()) out.parentEntityKey = profile.parentEntityKey.trim();
  if (profile.parentCompanyWorkspaceId?.trim()) out.parentCompanyWorkspaceId = profile.parentCompanyWorkspaceId.trim();
  if (profile.legalName?.trim()) out.legalName = profile.legalName.trim();
  const taxIds = (profile.taxIds || []).filter((id) => id.value?.trim());
  if (taxIds.length) out.taxIds = taxIds.map((id) => ({ ...id, country: id.country.trim(), value: id.value.trim() }));
  const address = profile.address;
  if (address && Object.values(address).some(part => typeof part === 'string' && part.trim())) {
    out.address = { line1: address.line1?.trim() || '' };
    if (address.line2?.trim()) out.address.line2 = address.line2.trim();
    if (address.city?.trim()) out.address.city = address.city.trim();
    if (address.region?.trim()) out.address.region = address.region.trim();
    if (address.postalCode?.trim()) out.address.postalCode = address.postalCode.trim();
    if (address.country?.trim()) out.address.country = address.country.trim();
  }
  if (profile.logoDataUrl) out.logoDataUrl = profile.logoDataUrl;
  return Object.keys(out).length ? out : undefined;
}

export function compactEntityProfiles(value: unknown): EntityProfiles {
  const sent = (value && typeof value === 'object' ? value : {}) as EntityProfiles;
  const out: EntityProfiles = {};
  const books = compactProfile(sent.books || {});
  if (books) out.books = books;
  const labels: Record<string, EntityProfile> = {};
  for (const [key, profile] of Object.entries(sent.labels || {})) {
    const compacted = compactProfile(profile || {});
    if (compacted) labels[key] = compacted;
  }
  if (Object.keys(labels).length) out.labels = labels;
  return out;
}

function logoBytes(dataUrl: string | undefined): number {
  if (!dataUrl) return 0;
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor(base64.length * 3 / 4) - padding);
}

export function entityLogoBytes(value: unknown): number {
  const profiles = compactEntityProfiles(value);
  return [profiles.books, ...Object.values(profiles.labels || {})].reduce((sum, profile) => sum + logoBytes(profile?.logoDataUrl), 0);
}

export function entityProfilesProblem(value: unknown, options: {
  storedKeys?: Iterable<string>;
} = {}): string | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'Send the entity profiles as an object.';
  const shape = z.object({ books: formProfileSchema.optional(), labels: z.record(z.string(), formProfileSchema).optional() }).safeParse(value);
  if (!shape.success) return shape.error.issues[0]?.message || 'Check the entity profiles.';
  const stored = new Set(options.storedKeys || []);
  for (const key of Object.keys(shape.data.labels || {})) {
    if (stored.has(key) && key && key.length <= 200) continue;
    if (!key || key.length > 200 || !LABEL_KEY.test(key)) return 'A label profile is keyed "dimension:node" (e.g. world:World A).';
  }
  const parsed = profilesSchema.safeParse(compactEntityProfiles(shape.data));
  if (!parsed.success) return parsed.error.issues[0]?.message || 'Check the entity profiles.';
  const compacted = parsed.data as EntityProfiles;
  const targets = Object.keys(compacted.labels || {}).length + (compacted.books ? 1 : 0);
  if (targets > MAX_ENTITY_PROFILES) return `A workspace may describe at most ${MAX_ENTITY_PROFILES} entities.`;
  const logos = entityLogoBytes(compacted);
  if (logos > MAX_TOTAL_LOGO_BYTES) return `All logos together may be at most ${MAX_TOTAL_LOGO_BYTES / 1024} KB; these are ${Math.ceil(logos / 1024)} KB. Use smaller logos or remove one.`;
  const parents = new Map(Object.entries(compacted.labels || {}).map(([key, profile]) => [key, profile.parentEntityKey]));
  for (const [key, parent] of parents) {
    if (!parent) continue;
    if (parent === key) return 'An entity cannot be its own parent.';
    const seen = new Set([key]);
    let current: string | undefined = parent;
    while (current && parents.has(current)) {
      if (seen.has(current)) return 'Entity parent relationships cannot contain a cycle.';
      seen.add(current);
      current = parents.get(current);
    }
  }
  return null;
}

function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort(byCodeUnit).map(key => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function entityProfilesRevision(value: unknown): string {
  const text = stableJson(compactEntityProfiles(value));
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ (b >>> 15), 0x2c1b3c6d) >>> 0;
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

export function removedEntityProfiles(stored: unknown, next: unknown): string[] {
  const before = compactEntityProfiles(stored), after = compactEntityProfiles(next);
  const removed = Object.keys(before.labels || {}).filter(key => !after.labels?.[key]);
  return before.books && !after.books ? ['books', ...removed] : removed;
}

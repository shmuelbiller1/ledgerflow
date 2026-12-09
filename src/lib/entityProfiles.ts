/**
 * C-99 (PLAN §10): the profile of an entity — the books or one label value — kept on the workspace
 * (`entityProfiles`) and edited only by owners and accountants through `savedlist.entityprofiles`.
 * An entity's profile is its registry identity: the legal name it trades as, the tax identification
 * numbers it holds (VAT, company registry, EIN…), its registered address, and the logo that marks it.
 * Kept apart from facts (src/lib/rules/facts.ts): a fact is a statement a rule composes; a profile is
 * the record this screen maintains. Kept apart from branding (src/lib/branding.ts): branding is how
 * documents look; a profile is who the entity legally is. Pure — the check and the compaction run in
 * the browser and on the server, so a save can never store what the other side would refuse.
 */
import { z } from 'zod';
import { LOGO_DATA_URL, MAX_LOGO_BYTES } from './brandingConstants';

/** What a tax identification number is, beside the country that issued it. */
export const TAX_ID_KINDS = ['vat', 'company', 'tax', 'other'] as const;
export type TaxIdKind = (typeof TAX_ID_KINDS)[number];

export const TAX_ID_KIND_LABELS: Record<TaxIdKind, { en: string; he: string }> = {
  vat: { en: 'VAT number', he: 'מספר מע"מ' },
  company: { en: 'Company registry', he: 'מספר רישום חברה' },
  tax: { en: 'Tax ID', he: 'מספר מס' },
  other: { en: 'Other', he: 'אחר' },
};

/** One identification number: the country that issued it (ISO 3166-1 alpha-2) and what it is. */
export interface EntityTaxId {
  country: string;
  kind: TaxIdKind;
  value: string;
}

/** The registered address an entity files from. */
export interface EntityAddress {
  line1: string;
  line2?: string;
  city?: string;
  region?: string;
  postalCode?: string;
  country?: string;
}

/** One entity's profile: legal name, tax ids, registered address, logo. */
export interface EntityProfile {
  /** the name the entity is registered under */
  legalName?: string;
  /** the identification numbers it holds */
  taxIds?: EntityTaxId[];
  /** the address it files from */
  address?: EntityAddress;
  /** PNG or JPEG data URL, the same representation branding uses */
  logoDataUrl?: string;
}

/**
 * Where profiles are kept: the books' own and one per label value, keyed `dimensionId:nodeId` — the
 * same shape as TaxProfiles and FactSources, so the same targets (books, labels, world nodes) open.
 */
export interface EntityProfiles {
  books?: EntityProfile;
  labels?: Record<string, EntityProfile>;
}

/** The most entities one workspace may describe — a sanity cap, not a business rule. */
export const MAX_ENTITY_PROFILES = 100;
/** The most identification numbers one entity may hold. */
export const MAX_TAX_IDS = 10;

const ISO2 = /^[A-Z]{2}$/;

const taxIdSchema = z.object({
  country: z.string().trim().regex(ISO2, 'A tax id needs the issuing country as two uppercase letters (e.g. IL, US).'),
  kind: z.enum(TAX_ID_KINDS),
  value: z.string().trim().min(1).max(64),
});

const addressSchema = z.object({
  line1: z.string().trim().min(1, 'An address needs a street line (line 1).').max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().max(100).optional(),
  region: z.string().trim().max(100).optional(),
  postalCode: z.string().trim().max(40).optional(),
  country: z.string().trim().max(100).optional(),
});

const profileSchema = z.object({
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

const profilesSchema = z.object({
  books: profileSchema.optional(),
  labels: z.record(z.string().min(1).max(200), profileSchema).optional(),
});

/** Drop what a form leaves blank, so an empty field clears itself instead of saving "". */
function compactProfile(profile: EntityProfile): EntityProfile | undefined {
  const out: EntityProfile = {};
  if (profile.legalName?.trim()) out.legalName = profile.legalName.trim();
  const taxIds = (profile.taxIds || []).filter((id) => id.value?.trim());
  if (taxIds.length) out.taxIds = taxIds.map((id) => ({ ...id, country: id.country.trim().toUpperCase(), value: id.value.trim() }));
  const address = profile.address;
  if (address?.line1?.trim()) {
    out.address = { line1: address.line1.trim() };
    if (address.line2?.trim()) out.address.line2 = address.line2.trim();
    if (address.city?.trim()) out.address.city = address.city.trim();
    if (address.region?.trim()) out.address.region = address.region.trim();
    if (address.postalCode?.trim()) out.address.postalCode = address.postalCode.trim();
    if (address.country?.trim()) out.address.country = address.country.trim();
  }
  if (profile.logoDataUrl) out.logoDataUrl = profile.logoDataUrl;
  return Object.keys(out).length ? out : undefined;
}

/** The profiles with every blank dropped, ready to store. */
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

/** The first thing wrong with what was sent, or null when it can be saved. */
export function entityProfilesProblem(value: unknown): string | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'Send the entity profiles as an object.';
  const parsed = profilesSchema.safeParse(value);
  if (!parsed.success) return parsed.error.issues[0]?.message || 'Check the entity profiles.';
  const compacted = compactEntityProfiles(parsed.data);
  const targets = Object.keys(compacted.labels || {}).length + (compacted.books ? 1 : 0);
  if (targets > MAX_ENTITY_PROFILES) return `A workspace may describe at most ${MAX_ENTITY_PROFILES} entities.`;
  return null;
}

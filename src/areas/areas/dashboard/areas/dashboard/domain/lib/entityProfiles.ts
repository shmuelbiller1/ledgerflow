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
import { taxBothRows } from '../locales/both/tax-both';
import { z } from 'zod';
import { LOGO_DATA_URL, MAX_LOGO_BYTES } from './brandingConstants';
import { appShared } from '../locales/areas/app-shared';

/** What a tax identification number is, beside the country that issued it. */
export const TAX_ID_KINDS = ['vat', 'company', 'tax', 'other'] as const;
export type TaxIdKind = (typeof TAX_ID_KINDS)[number];

export const TAX_ID_KIND_LABELS: Record<TaxIdKind, { en: string; he: string }> = {
  vat: taxBothRows['entityProfiles.vat'],
  company: taxBothRows['entityProfiles.company'],
  tax: taxBothRows['entityProfiles.tax'],
  other: taxBothRows['entityProfiles.other'],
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
  /** Stable `dimensionId:nodeId` key of the parent entity profile in a shared workspace (Path B). */
  parentEntityKey?: string;
  /** Parent company's workspace ID for a separate-workspace entity (Path A). Informational only; does not grant access or change group consolidation. */
  parentCompanyWorkspaceId?: string;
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
/**
 * C-99 follow-up (AI #1 audit of #1277): all logos of one workspace together, in image bytes. Every save sends the
 * whole set, and a data URL is a third larger than the image, so 512 KB of logos is about 700 KB of request — under
 * the server's 1 MB JSON limit with room for a hundred profiles' text. The screen says so.
 */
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

/**
 * What a form may send before its blanks are dropped: the right types, any field possibly empty. Checked first, so
 * compaction only ever reads strings and lists; the strict schemas above then check what would be stored.
 */
const formText = (max: number) => z.string().max(max).optional();
const formProfileSchema = z.object({
  parentEntityKey: formText(200),
  parentCompanyWorkspaceId: formText(200),
  legalName: formText(400),
  taxIds: z.array(z.object({ country: z.string().max(10), kind: z.enum(TAX_ID_KINDS), value: z.string().max(128) })).max(50).optional(),
  address: z.object({ line1: formText(400), line2: formText(400), city: formText(200), region: formText(200), postalCode: formText(80), country: formText(200) }).optional(),
  logoDataUrl: z.string().max(Math.ceil(MAX_LOGO_BYTES * 4 / 3) + 40).optional(),
});

/** A label profile is keyed `dimensionId:nodeId`, as tax and branding profiles are (`world:World A`, `property:A/C1`). */
const LABEL_KEY = /^[^:\s][^:]*:\S.*$/;

const profilesSchema = z.object({
  books: profileSchema.optional(),
  // the key's `dimension:node` shape is checked in entityProfilesProblem, where keys already stored are tolerated
  labels: z.record(z.string().min(1).max(200), profileSchema).optional(),
});

/** Drop what a form leaves blank, so an empty field clears itself instead of saving "". */
function compactProfile(profile: EntityProfile): EntityProfile | undefined {
  const out: EntityProfile = {};
  if (profile.parentEntityKey?.trim()) out.parentEntityKey = profile.parentEntityKey.trim();
  if (profile.parentCompanyWorkspaceId?.trim()) out.parentCompanyWorkspaceId = profile.parentCompanyWorkspaceId.trim();
  if (profile.legalName?.trim()) out.legalName = profile.legalName.trim();
  const taxIds = (profile.taxIds || []).filter((id) => id.value?.trim());
  // the country is only trimmed: the check refuses lower case ("il"), so nothing that passes it is changed here
  if (taxIds.length) out.taxIds = taxIds.map((id) => ({ ...id, country: id.country.trim(), value: id.value.trim() }));
  const address = profile.address;
  // an address emptied of every line clears itself; one that keeps a city but loses its street line is kept, so
  // the check refuses it by name instead of the city being dropped without a word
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

/** The image bytes of one logo data URL (its base64 part, without the padding). */
function logoBytes(dataUrl: string | undefined): number {
  if (!dataUrl) return 0;
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor(base64.length * 3 / 4) - padding);
}

/** All logos of these profiles together, in image bytes (checked against MAX_TOTAL_LOGO_BYTES). */
export function entityLogoBytes(value: unknown): number {
  const profiles = compactEntityProfiles(value);
  return [profiles.books, ...Object.values(profiles.labels || {})].reduce((sum, profile) => sum + logoBytes(profile?.logoDataUrl), 0);
}

/**
 * The first thing wrong with what was sent, or null when it can be saved. The check runs on the profiles as they
 * would be stored — blanks dropped first — so "leave a field empty to clear it" holds: an emptied tax id, a blank
 * added tax-id row or an emptied address line 1 clears that part instead of being refused (AI #1 audit of #1277).
 */
export function entityProfilesProblem(value: unknown, options: {
  /**
   * Label keys already stored. A profile saved before keys had to be `dimension:node` keeps its key, so one old key
   * never locks the workspace out of saving (AI #1 audit of #1293, nit 4); only new keys must have the shape.
   */
  storedKeys?: Iterable<string>;
} = {}): string | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return appShared.t('entityProfiles.sendEntityProfilesAsObject');
  const shape = z.object({ books: formProfileSchema.optional(), labels: z.record(z.string(), formProfileSchema).optional() }).safeParse(value);
  if (!shape.success) return shape.error.issues[0]?.message || appShared.t('entityProfiles.checkEntityProfiles');
  // keys are checked as sent: a profile emptied to nothing is dropped, but its key must still be well formed
  const stored = new Set(options.storedKeys || []);
  for (const key of Object.keys(shape.data.labels || {})) {
    if (stored.has(key) && key && key.length <= 200) continue;
    if (!key || key.length > 200 || !LABEL_KEY.test(key)) return appShared.t('entityProfiles.labelProfileKeyedDimensionNode');
  }
  const parsed = profilesSchema.safeParse(compactEntityProfiles(shape.data));
  if (!parsed.success) return parsed.error.issues[0]?.message || appShared.t('entityProfiles.checkEntityProfiles');
  const compacted = parsed.data as EntityProfiles;
  const targets = Object.keys(compacted.labels || {}).length + (compacted.books ? 1 : 0);
  if (targets > MAX_ENTITY_PROFILES) return appShared.t('entityProfiles.workspaceMayDescribeMostEntities', { maxEntityProfiles: MAX_ENTITY_PROFILES });
  const logos = entityLogoBytes(compacted);
  if (logos > MAX_TOTAL_LOGO_BYTES) return appShared.t('entityProfiles.allLogosTogetherMayBe', { maxTotalLogoBytes: MAX_TOTAL_LOGO_BYTES / 1024, ceil: Math.ceil(logos / 1024) });
  const parents = new Map(Object.entries(compacted.labels || {}).map(([key, profile]) => [key, profile.parentEntityKey]));
  for (const [key, parent] of parents) {
    if (!parent) continue;
    if (parent === key) return appShared.t('entityProfiles.entityCannotBeItsOwn');
    const seen = new Set([key]);
    let current: string | undefined = parent;
    while (current && parents.has(current)) {
      if (seen.has(current)) return appShared.t('entityProfiles.entityParentRelationshipsCannotContain');
      seen.add(current);
      current = parents.get(current);
    }
  }
  return null;
}

/** Code-unit order, the same in every browser and on the server (localeCompare would vary with the locale). */
function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Keys in one order at every level, so the same profiles always print the same text. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort(byCodeUnit).map(key => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * The revision of a set of profiles: a short fingerprint of exactly what is stored (blanks dropped, keys sorted),
 * the same in the browser and on the server. A save sends the revision it read; the server refuses it (409) when the
 * stored profiles have changed since, so two people editing different entities cannot silently undo each other.
 * Not a security measure — only a check that the saver saw the current set.
 */
export function entityProfilesRevision(value: unknown): string {
  const text = stableJson(compactEntityProfiles(value));
  // two FNV-1a passes with different offsets: 64 bits, enough to tell edits apart
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ (b >>> 15), 0x2c1b3c6d) >>> 0;
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

/** The label profiles (and the books') the stored set has that `next` would drop. */
export function removedEntityProfiles(stored: unknown, next: unknown): string[] {
  const before = compactEntityProfiles(stored), after = compactEntityProfiles(next);
  const removed = Object.keys(before.labels || {}).filter(key => !after.labels?.[key]);
  return before.books && !after.books ? ['books', ...removed] : removed;
}

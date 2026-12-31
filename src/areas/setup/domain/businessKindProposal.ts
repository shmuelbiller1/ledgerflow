import { BUSINESS_PRESETS } from '../../../lib/businessPresets';
import { setupChoicesRows } from '../../../locales/both/setup-choices';

/** The words that point to each kind of business, beside the preset's own name in every language. */
const WORDS: Readonly<Record<string, readonly string[]>> = {
  retail: ['shop', 'shops', 'store', 'stores', 'retail', 'bakery', 'grocer', 'boutique', 'tienda', 'comercio', 'minorista', 'panaderia'],
  multi_brand_ecommerce: ['online store', 'online shop', 'e-commerce', 'ecommerce', 'tienda en linea', 'tienda online'],
  hospitality: ['restaurant', 'restaurants', 'cafe', 'coffee shop', 'bar', 'restaurante', 'cafeteria'],
  service: ['services', 'consulting', 'consultancy', 'servicios', 'consultoria'],
  creative: ['freelancer', 'freelance', 'designer', 'photographer', 'disenador', 'fotografo'],
  software_agency: ['agency', 'agencia'],
  construction: ['construction', 'builder', 'contractor', 'construccion', 'contratista'],
  manufacturing: ['manufacturing', 'factory', 'fabricacion', 'produccion'],
  regional_distributor: ['wholesale', 'distribution', 'distributor', 'mayorista', 'distribucion'],
  logistics: ['transport', 'delivery', 'trucking', 'courier', 'transporte', 'logistica', 'entrega'],
  nonprofit: ['non-profit', 'nonprofit', 'charity', 'sin animo de lucro', 'asociacion'],
  realestate: ['real estate', 'property management', 'inmobiliaria'],
  healthcare: ['clinic', 'medical', 'dental', 'doctor', 'clinica', 'medico'],
  agriculture: ['farm', 'farming', 'agriculture', 'granja', 'agricultura'],
  automotive: ['vehicle repair', 'car repair', 'mechanic', 'garage', 'taller', 'mecanico'],
  saas: ['saas', 'software', 'app', 'apps'],
  subscription_box: ['subscription box', 'caja de suscripcion'],
  import_export: ['import and export', 'importacion', 'exportacion'],
  franchise: ['franchise', 'franquicia'],
  renewable_energy: ['solar', 'wind power', 'renewable energy', 'energia renovable'],
  holding_company: ['holding company', 'group of companies', 'grupo de empresas'],
  private_equity: ['investment fund', 'private equity', 'fondo de inversion'],
  personal: ['household', 'personal', 'hogar'],
};

/** Words as people write them: small letters, no accents or punctuation, one space between words. */
const wordsOf = (text: string) => ` ${text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/** The preset's own name in each language, from the locale table (never written inside the code). */
function namesOfKind(id: string): string[] {
  const rows = setupChoicesRows as Readonly<Record<string, { en?: string; he?: string; es?: string } | undefined>>;
  const names: string[] = [];
  for (const key of [`preset.${id}`, `template.${id}.name`]) {
    const row = rows[key];
    if (!row) continue;
    for (const value of [row.en, row.es, row.he]) if (typeof value === 'string' && value.trim()) names.push(value);
  }
  return names;
}

/**
 * Step 1: the kinds of business that fit what the company says about itself. Only what the words
 * hold: a text with no clear fit proposes nothing. The person still confirms once; this never ticks
 * a box by itself.
 */
const isHebrew = (word: string) => /[\u0590-\u05FF]/.test(word);
const hasWord = (text: string, word: string) => {
  const clean = wordsOf(word).trim();
  if (!clean) return false;
  // a Hebrew word often carries a one-letter prefix; match it inside the word
  return isHebrew(clean) ? text.includes(clean) : text.includes(` ${clean} `);
};

export function proposeBusinessKinds(text: string): string[] {
  const words = wordsOf(text);
  if (!words.trim()) return [];
  return BUSINESS_PRESETS
    .filter(preset => [...(WORDS[preset.id] ?? []), ...namesOfKind(preset.id)].some(word => hasWord(words, word)))
    .map(preset => preset.id);
}

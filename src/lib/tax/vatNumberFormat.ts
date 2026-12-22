export type VatCountry =
  | 'AT' | 'BE' | 'BG' | 'HR' | 'CY' | 'CZ' | 'DK' | 'EE' | 'FI'
  | 'FR' | 'DE' | 'EL' | 'HU' | 'IE' | 'IT' | 'LV' | 'LT' | 'LU'
  | 'MT' | 'NL' | 'PL' | 'PT' | 'RO' | 'SK' | 'SI' | 'ES' | 'SE'
  | 'GB' | 'XI';

interface VatCountryFormat {
  pattern: RegExp;
  source: string;
  reviewedOn: string;
}

const EU_SOURCE = 'https://taxation-customs.ec.europa.eu/taxation/vat/vat-directive/vat-rates/country-specific-information-vat_en';
const UK_SOURCE = 'https://www.gov.uk/hmrc-internal-manuals/vat-registration-manual/vatreg03700';
const REVIEWED = '2026-10-11';
const eu = (pattern: RegExp): VatCountryFormat =>
  ({ pattern, source: EU_SOURCE, reviewedOn: REVIEWED });

export const VAT_COUNTRY_FORMATS: Readonly<Record<VatCountry, VatCountryFormat>> = {
  AT: eu(/^U[0-9]{8}$/),
  BE: eu(/^[01][0-9]{9}$/),
  BG: eu(/^[0-9]{9,10}$/),
  HR: eu(/^[0-9]{11}$/),
  CY: eu(/^[0-9]{8}[A-Z]$/),
  CZ: eu(/^(?:[0-9]{8}|[0-9]{9}|[0-9]{10})$/),
  DK: eu(/^[0-9]{8}$/),
  EE: eu(/^[0-9]{9}$/),
  FI: eu(/^[0-9]{8}$/),
  FR: eu(/^[A-HJ-NP-Z0-9]{2}[0-9]{9}$/),
  DE: eu(/^[0-9]{9}$/),
  EL: eu(/^[0-9]{9}$/),
  HU: eu(/^[0-9]{8}$/),
  IE: eu(/^(?:[0-9]{7}[A-W](?:[AH])?|[0-9][A-Z*+][0-9]{5}[A-W])$/),
  IT: eu(/^[0-9]{11}$/),
  LV: eu(/^[0-9]{11}$/),
  LT: eu(/^(?:[0-9]{9}|[0-9]{12})$/),
  LU: eu(/^[0-9]{8}$/),
  MT: eu(/^[0-9]{8}$/),
  NL: eu(/^[0-9]{9}B[0-9]{2}$/),
  PL: eu(/^[0-9]{10}$/),
  PT: eu(/^[0-9]{9}$/),
  RO: eu(/^[0-9]{2,10}$/),
  SK: eu(/^[0-9]{10}$/),
  SI: eu(/^[0-9]{8}$/),
  ES: eu(/^(?:[A-Z][0-9]{7}[A-Z0-9]|[0-9]{8}[A-Z])$/),
  SE: eu(/^[0-9]{10}01$/),
  GB: { pattern: /^(?:[0-9]{9}|[0-9]{12}|GD[0-9]{3}|HA[0-9]{3})$/, source: UK_SOURCE, reviewedOn: REVIEWED },
  XI: eu(/^[0-9]{9}$/),
};

function canonicalCountry(country: unknown): VatCountry | null {
  if (typeof country !== 'string') return null;
  const canonical = country.toUpperCase().trim();
  const value = canonical === 'GR' ? 'EL' : canonical === 'UK' ? 'GB' : canonical;
  return Object.prototype.hasOwnProperty.call(VAT_COUNTRY_FORMATS, value)
    ? value as VatCountry : null;
}

export type VatFormatProblem =
  | 'unsupported-country' | 'characters' | 'country-mismatch'
  | 'format' | 'placeholder';

export type VatFormatCheck =
  | { status: 'empty'; country: VatCountry | null; problem: null; masked: null }
  | { status: 'warning'; country: VatCountry | null; problem: VatFormatProblem; masked: null }
  | { status: 'valid-format'; country: VatCountry; problem: null; masked: string };

const WARNING_MESSAGE: Readonly<Record<VatFormatProblem, string>> = {
  'unsupported-country': 'Choose a supported EU country or the UK before checking the VAT number.',
  characters: 'Use letters, digits, and ordinary spaces, dots or hyphens only.',
  'country-mismatch': 'The VAT number prefix does not match the selected country.',
  format: 'The VAT number does not match the selected country’s expected format.',
  placeholder: 'An all-zero placeholder is not a usable VAT number.',
};

export function checkVatNumber(value: unknown, selectedCountry: unknown): VatFormatCheck {
  const country = canonicalCountry(selectedCountry);
  if (value === null || value === undefined || value === '' ||
      (typeof value === 'string' && !value.trim())) {
    return { status: 'empty', country, problem: null, masked: null };
  }
  if (!country) {
    return { status: 'warning', country: null, problem: 'unsupported-country', masked: null };
  }
  if (typeof value !== 'string' || value.length > 45 ||
      !/^[A-Za-z0-9 .\-*+]+$/.test(value.trim())) {
    return { status: 'warning', country, problem: 'characters', masked: null };
  }
  const compact = value.toUpperCase().replace(/[ .-]/g, '');
  const embedded = compact.slice(0, 2);
  const prefixed = Object.prototype.hasOwnProperty.call(VAT_COUNTRY_FORMATS, embedded);
  const local = VAT_COUNTRY_FORMATS[country].pattern.test(compact)
    ? compact : prefixed && embedded === country ? compact.slice(2) : compact;
  if (VAT_COUNTRY_FORMATS[country].pattern.test(local)) {
    if (!/[1-9]/.test(local)) {
      return { status: 'warning', country, problem: 'placeholder', masked: null };
    }
    return {
      status: 'valid-format', country, problem: null,
      masked: country + '••••' + (local.length > 4 ? local.slice(-4) : ''),
    };
  }
  if (prefixed && embedded !== country) {
    return { status: 'warning', country, problem: 'country-mismatch', masked: null };
  }
  return { status: 'warning', country, problem: 'format', masked: null };
}

export function vatFormatWarning(check: VatFormatCheck): string | null {
  return check.status === 'warning' ? WARNING_MESSAGE[check.problem] : null;
}

export function maskVatNumber(value: unknown, selectedCountry: unknown): string | null {
  return checkVatNumber(value, selectedCountry).masked;
}

export const VAT_COUNTRIES = Object.freeze(
  Object.keys(VAT_COUNTRY_FORMATS) as VatCountry[],
);

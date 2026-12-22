import { optionalBool, z } from './validation';
import {
  BRANDED_DOCUMENTS,
  BRANDED_DOCUMENT_LABELS,
  DEFAULT_BRAND_COLOR,
  DOCUMENT_STYLES,
  LOGO_DATA_URL,
  MAX_LOGO_BYTES,
  brandColor,
  type BrandedDocument,
  type WorkspaceBranding,
} from './brandingConstants';

export {
  BRANDED_DOCUMENTS,
  BRANDED_DOCUMENT_LABELS,
  DEFAULT_BRAND_COLOR,
  DOCUMENT_STYLES,
  LOGO_DATA_URL,
  MAX_LOGO_BYTES,
  brandColor,
  type BrandedDocument,
  type WorkspaceBranding,
};

export const BrandingSchema = z.object({
  logoDataUrl: z.string().max(Math.ceil(MAX_LOGO_BYTES * 4 / 3) + 40).regex(LOGO_DATA_URL, 'The logo must be a PNG or JPEG image').optional().or(z.literal('')),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1F6FEB').optional().or(z.literal('')),
  address: z.string().max(300).optional(),
  footer: z.string().max(300).optional(),
  terms: z.object(Object.fromEntries(BRANDED_DOCUMENTS.map(d => [d, z.string().max(2000).optional()])) as Record<BrandedDocument, z.ZodOptional<z.ZodString>>).partial().strict().optional(),
  showPaymentQr: optionalBool,
  language: z.enum(['en', 'he']).optional(),
  style: z.enum(['classic', 'bold', 'minimal']).optional(),
  hideQuantity: optionalBool,
  hidePoweredBy: optionalBool,
}).strict();

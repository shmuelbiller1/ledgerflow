import { appHelpWords } from '../locales/areas/app-help';
/**
 * The print paper itself: its name, the CSS keyword for it, and the browser-only key it is remembered
 * under (A-218). Kept apart from `printLayout.ts` so a module that only needs to *ask for* the paper —
 * the document PDF download path — does not import the measuring and `@page` rule building as well.
 * Nothing here computes an amount or reads the books.
 */
export type PrintPaper = 'a4' | 'letter';

export interface PrintPaperSize {
  value: PrintPaper;
  label: string;
  /** the CSS `size:` keyword browsers understand */
  cssName: string;
  widthMm: number;
  heightMm: number;
}

/**
 * Named sizes, built from plain data (mm) so this module has nothing to translate or format: the label a
 * screen shows is made where it is shown. That keeps the leaf tiny — it is the only part of the print
 * paper every PDF-downloading screen carries.
 */
const SIZES: readonly (readonly [PrintPaper, string, number, number])[] = [
  ['a4', 'A4', 210, 297],
  ['letter', 'Letter', 215.9, 279.4],
];

export const PRINT_PAPER_SIZES: readonly PrintPaperSize[] = SIZES.map(([value, cssName, widthMm, heightMm]) => ({
  value, cssName, widthMm, heightMm, label: cssName === 'A4' ? appHelpWords.t('printPaper.a4210297Mm') : appHelpWords.t('printPaper.usLetter8511'),
}));

/** Where the chosen paper is remembered; a browser-only preference, not a workspace setting. */
export const PRINT_PAPER_STORAGE_KEY = 'lf_print_paper';

export function isPrintPaper(value: unknown): value is PrintPaper {
  return value === 'a4' || value === 'letter';
}

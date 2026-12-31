import { appShared } from '../locales/areas/app-shared';
/**
 * Code 128, code set B (ISO/IEC 15417). Printable ASCII tags, with the mandatory weighted
 * modulo-103 checksum, stop symbol and ten-module quiet zones. Geometry only: no I/O or HTML.
 * Symbol widths are the standard's 107 symbol patterns, alternating bar and space widths.
 */
const PATTERNS = /* @__PURE__ */ (
  '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 ' +
  '221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 ' +
  '221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 ' +
  '212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 ' +
  '231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 ' +
  '231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 ' +
  '314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 ' +
  '112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 ' +
  '111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 ' +
  '214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 ' +
  '114131 311141 411131 211412 211214 211232 2331112'
).split(' ');

export const CODE128_MAX_LENGTH = 32;
export function code128Problem(text: string): string | null {
  return !text || text.length > CODE128_MAX_LENGTH || !/^[\x20-\x7e]+$/.test(text)
    ? appShared.t('code128.use1PrintableEnglishLetters', { code128MaxLength: CODE128_MAX_LENGTH })
    : null;
}

/** Start B, data symbols, checksum, stop. No automatic changes to the stored tag. */
export function code128Symbols(text: string): number[] {
  const problem = code128Problem(text);
  if (problem) throw new Error(problem);
  const data = Array.from(text, character => character.charCodeAt(0) - 32);
  const checksum = data.reduce((sum, value, index) => sum + value * (index + 1), 104) % 103;
  return [104, ...data, checksum, 106];
}

export interface Code128Geometry {
  width: number;
  bars: Array<{ x: number; width: number }>;
}

export function code128Geometry(text: string): Code128Geometry {
  let x = 10;
  const bars: Code128Geometry['bars'] = [];
  for (const symbol of code128Symbols(text)) {
    for (const [index, digit] of Array.from(PATTERNS[symbol]).entries()) {
      const width = Number(digit);
      if (index % 2 === 0) bars.push({ x, width });
      x += width;
    }
  }
  return { width: x + 10, bars };
}

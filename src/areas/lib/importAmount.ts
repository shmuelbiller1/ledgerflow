import { TruthEngine } from '../modules/integrity/TruthEngine';

/** Parse a user-supplied amount using the selected book's minor-unit scale. */
export function parseImportedAmount(value: string | number | null | undefined, currency: string): number {
  return TruthEngine.parseAmountToCents(value, currency);
}

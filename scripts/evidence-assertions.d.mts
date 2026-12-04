/** Types for scripts/evidence-assertions.mjs (DEF-160). */
export function withoutComments(text: string, sql: boolean): string;
export function countChecks(file: string): number;
export function citedFiles(): string[];
export function compare(): {
  recorded: Record<string, number>;
  lower: Array<[string, number, number]>;
  unrecorded: Array<[string, number]>;
  raised: Array<[string, number]>;
};

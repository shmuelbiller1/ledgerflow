export { LEGACY_ROOTS } from './source-sets.mjs';
export function isLegacySourcePath(file: string): boolean;
export function parseGitNameStatusZ(raw: string): Array<{ status: string; path: string }>;
export function addedLegacySourceFiles(changes: Array<{ status: string; path: string }>): string[];

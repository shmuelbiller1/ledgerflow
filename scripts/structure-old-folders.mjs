/**
 * Old folders are closed (AI #21, Step 2). This plain-JS copy is used by the CI changes job and
 * npm run ready, which do not load TypeScript. src/tests/structure-guard.test.ts covers the same
 * parsing and rule with a made-up list; the full TypeScript scanner lives in structure-baseline.ts.
 */
import { LEGACY_ROOTS, isGeneratedFile } from './source-sets.mjs';

const SOURCE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;
const compare = (a, b) => (a === b ? a.localeCompare(b) : a < b ? -1 : 1);
export function isLegacySourcePath(file) {
  if (!SOURCE_EXT.test(file)) return false;
  if (isGeneratedFile(file)) return false;
  if (/^src\/[^/]+$/.test(file)) return true;
  return LEGACY_ROOTS.some(root => root !== 'src' && file.startsWith(`${root}/`));
}
export function parseGitNameStatusZ(raw) {
  const parts = raw.split('\0');
  if (parts.at(-1) === '') parts.pop();
  const out = [];
  for (let i = 0; i < parts.length;) {
    const status = parts[i++];
    const count = /^[RC]/.test(status) ? 2 : 1;
    for (let k = 0; k < count && i < parts.length; k++) out.push({ status: status[0], path: parts[i++] });
  }
  return out;
}
export function addedLegacySourceFiles(changes) {
  return changes.filter(change => change.status === 'A' && isLegacySourcePath(change.path)).map(change => change.path).sort(compare);
}

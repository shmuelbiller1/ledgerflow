/**
 * Old folders are closed (AI #21, Step 2). The rule lives in `scripts/ci-change-scope.mjs` so the
 * `changes` job and the docs-only temp copy can run it with only Node built-ins. This file
 * re-exports the rule for `npm run ready` and the tests. The full TypeScript scanner lives in
 * `scripts/structure-baseline.ts`.
 */
export { addedLegacySourceFiles, isLegacySourcePath, parseGitNameStatusZ } from './ci-change-scope.mjs';

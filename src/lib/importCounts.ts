import type { ImportIssue } from './recordImport';

/**
 * J-14: before anything is saved, one sentence says what the import will do with the file: how many
 * rows will be added, how many skipped because they are already here, and how many refused (each
 * refused row's reason is in the preview). Until the person runs the check, "skipped" is not known
 * for certain, so the sentence says the server decides it; after the check it uses the check's
 * numbers, which are the import's numbers (src/tests/j14-import-preview-counts.test.ts).
 */
export function importCounts(input: {
  fileRows: number; passing: number; errors: ImportIssue[];
  check: { created: number; skipped: ImportIssue[] } | null;
}) {
  const refused = new Set(input.errors.map(e => e.row)).size;
  if (input.check) return { fileRows: input.fileRows, added: input.check.created, skipped: input.check.skipped.length, refused, checked: true };
  // a failed check lists refused rows that passed this browser's checks: they are not added either
  return { fileRows: input.fileRows, added: Math.max(0, Math.min(input.passing, input.fileRows - refused)), skipped: null, refused, checked: false };
}

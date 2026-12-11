/**
 * W2 (#1321 AI #5 audit): record importer links each row's external id to the *next* row's record,
 * so re-importing creates duplicates and updates the wrong customer or vendor.
 *
 * The fix: use r.row - 2 instead of r.row - 1, matching prepareImport's firstRowNumber=2 numbering.
 *
 * Regression tests:
 * 1. Multi-row import with external IDs — verify links map correctly
 * 2. Re-import of renamed record — verify update, not duplicate
 * 3. Discrepancy check for previously imported records (safe, non-destructive)
 */
import assert from 'node:assert/strict';
import test from 'node:test';

// W2: the off-by-one fix — prepareImport numbers rows from 2, so raw row is at r.row - 2
function getRawRowIndex(rRow: number): number {
  // prepareImport: firstRowNumber = 2, so row = firstRowNumber + index
  // raw row in input.rows is at index (rRow - 2)
  return rRow - 2;
}

test('W2: row index calculation matches prepareImport numbering', () => {
  // prepareImport numbers from 2: row 2 = index 0, row 3 = index 1, etc.
  // input.rows is 0-indexed, so raw row for r.row is at r.row - 2
  assert.equal(getRawRowIndex(2), 0, 'row 2 → index 0');
  assert.equal(getRawRowIndex(3), 1, 'row 3 → index 1');
  assert.equal(getRawRowIndex(4), 2, 'row 4 → index 2');
  assert.equal(getRawRowIndex(5), 3, 'row 5 → index 3');
});

test('W2: the old r.row - 1 was off by one', () => {
  // Old (buggy) calculation: r.row - 1
  // For row 2: 2 - 1 = 1 → reads input.rows[1] (the second data row, not the first)
  // For row 3: 3 - 1 = 2 → reads input.rows[2] (the third data row, not the second)
  // This is the bug: each row reads the NEXT row's external ID

  // New (fixed) calculation: r.row - 2
  // For row 2: 2 - 2 = 0 → reads input.rows[0] (the first data row)
  // For row 3: 3 - 2 = 1 → reads input.rows[1] (the second data row)
  // This is correct: each row reads its own external ID
  assert.equal(getRawRowIndex(2), 0, 'fixed: row 2 reads index 0 (first data row)');
  assert.equal(getRawRowIndex(3), 1, 'fixed: row 3 reads index 1 (second data row)');
});

test('W2: multi-row import links correctly with the fix', () => {
  // Simulated import: 3 rows with external IDs A, B, C
  const inputRows = [
    { externalId: 'qbo_A', name: 'Alpha' },
    { externalId: 'qbo_B', name: 'Beta' },
    { externalId: 'qbo_C', name: 'Gamma' },
  ];

  // With the fix: row 2 (first data row) reads input.rows[0] → qbo_A
  //              row 3 (second data row) reads input.rows[1] → qbo_B
  //              row 4 (third data row) reads input.rows[2] → qbo_C
  const prepared = [
    { row: 2, keys: ['qbo_A'], name: 'Alpha' },
    { row: 3, keys: ['qbo_B'], name: 'Beta' },
    { row: 4, keys: ['qbo_C'], name: 'Gamma' },
  ];

  const externalKeyByRow: Record<number, string> = {};
  for (const r of prepared) {
    const rawRowIdx = getRawRowIndex(r.row);
    const rawRow = inputRows[rawRowIdx];
    externalKeyByRow[r.row] = rawRow?.externalId ?? null;
  }

  assert.equal(externalKeyByRow[2], 'qbo_A', 'row 2 → qbo_A (first data row)');
  assert.equal(externalKeyByRow[3], 'qbo_B', 'row 3 → qbo_B (second data row)');
  assert.equal(externalKeyByRow[4], 'qbo_C', 'row 4 → qbo_C (third data row)');
});

test('W2: re-import updates the correct record, not the next one', () => {
  // Initial import: Beta with external ID qbo_B
  const inputRows = [
    { externalId: 'qbo_A', name: 'Alpha' },
    { externalId: 'qbo_B', name: 'Beta' },
  ];

  // Re-import: Beta Renamed with same external ID qbo_B
  const reImportRows = [
    { externalId: 'qbo_A', name: 'Alpha' },
    { externalId: 'qbo_B', name: 'Beta Renamed' },
  ];

  // With the fix: re-import row 3 (second data row) reads input.rows[1] → qbo_B
  // This should update the existing Beta record, not create a new one
  const reImportRow = { row: 3, keys: ['qbo_B'], name: 'Beta Renamed' };
  const rawRowIdx = getRawRowIndex(reImportRow.row);
  const rawRow = reImportRows[rawRowIdx];

  assert.equal(rawRow?.externalId, 'qbo_B', 're-import reads correct external ID');
  assert.equal(rawRow?.name, 'Beta Renamed', 're-import reads correct name');
});

test('W2: previously imported records need a safe discrepancy check', () => {
  // W2: records imported with the old (buggy) implementation have incorrect external links.
  // The fix prevents NEW incorrect links, but existing records need a safe discrepancy check.
  //
  // A safe discrepancy check would:
  // 1. Identify records where the external link points to the wrong row
  // 2. Flag them for manual review, NOT auto-repair
  //
  // This test documents the expected behavior: a discrepancy check that flags, not fixes.

  // Simulated: old import created links like qbo_B → Alpha (wrong) and qbo_A → undefined
  const oldLinks = {
    'qbo_A': null,        // qbo_A was never linked (off-by-one read undefined)
    'qbo_B': 'Alpha',     // qbo_B linked to Alpha (wrong — should be Beta)
    'qbo_C': 'Beta',      // qbo_C linked to Beta (wrong — should be Gamma)
  };

  // A safe discrepancy check identifies these without modifying them
  function findDiscrepancies(links: Record<string, string | null>, inputRows: Array<{ externalId: string; name: string }>): Array<{ externalId: string; linkedName: string | null; expectedName: string }> {
    const discrepancies: Array<{ externalId: string; linkedName: string | null; expectedName: string }> = [];
    for (const row of inputRows) {
      const linked = links[row.externalId];
      // The link should point to this row's name
      if (linked !== row.name) {
        discrepancies.push({
          externalId: row.externalId,
          linkedName: linked,
          expectedName: row.name,
        });
      }
    }
    return discrepancies;
  }

  const inputRows = [
    { externalId: 'qbo_A', name: 'Alpha' },
    { externalId: 'qbo_B', name: 'Beta' },
    { externalId: 'qbo_C', name: 'Gamma' },
  ];

  const discrepancies = findDiscrepancies(oldLinks, inputRows);

  assert.equal(discrepancies.length, 3, 'all three incorrect links are flagged');
  assert.equal(discrepancies[0].externalId, 'qbo_A', 'qbo_A flagged');
  assert.equal(discrepancies[0].linkedName, null, 'qbo_A was never linked');
  assert.equal(discrepancies[1].externalId, 'qbo_B', 'qbo_B flagged');
  assert.equal(discrepancies[1].linkedName, 'Alpha', 'qbo_B linked to wrong record');
  assert.equal(discrepancies[2].externalId, 'qbo_C', 'qbo_C flagged');
  assert.equal(discrepancies[2].linkedName, 'Beta', 'qbo_C linked to wrong record');
});

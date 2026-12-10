/**
 * The rows of an expected-value table written one row per line, cells separated by ` | ` and trimmed.
 * Long tables of hand-worked answers read better this way than as nested array literals, and they are
 * not repeated token for token.
 */
export function textTable(table: string): string[][] {
  return table.trim().split('\n').map(row => row.split(' | ').map(cell => cell.trim()));
}

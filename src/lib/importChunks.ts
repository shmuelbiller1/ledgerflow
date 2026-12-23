/**
 * Q6 (#1477): a spreadsheet larger than the server's per-import request limit is imported in chunks —
 * each chunk is one ordinary validated request (MAX_IMPORT_ROWS rows), never a silent skip.
 *
 * A chunk carries the file-row number of its first row, so an issue reported by any chunk is reported
 * against the file, not against the chunk: `issues` carries the whole file's row numbers even when the
 * import went through six requests. Nothing in here drops a row: every row is in exactly one chunk,
 * in file order, and the caller reports both the chunks and the per-row issues.
 */
export interface ImportChunk<T> {
  /** 0-based index of the chunk. */
  index: number;
  /** The file-row number of the chunk's first row (inclusive). */
  firstRowNumber: number;
  /** The rows of the chunk; never empty; the whole file is covered in order. */
  rows: T[];
}

/**
 * Splits `rows` (the file's data rows, header already removed) into chunks of at most `size` rows.
 * `firstRowNumber` is the file-row number of the chunk's first row (the caller's header is row 1,
 * so the first data row is normally row 2).
 */
export function importChunks<T>(rows: readonly T[], firstRowNumber: number, size: number): ImportChunk<T>[] {
  if (!Number.isInteger(size) || size < 1) throw new Error('Chunk size must be a positive whole number');
  const chunks: ImportChunk<T>[] = [];
  for (let start = 0; start < rows.length; start += size) {
    chunks.push({ index: chunks.length, firstRowNumber: firstRowNumber + start, rows: rows.slice(start, start + size) });
  }
  return chunks;
}

/** A chunk's issues, renumbered against the FILE's row numbers (the server numbers rows against the chunk). */
export function chunkIssues<T extends { row: number }>(issues: readonly T[], chunk: ImportChunk<unknown>): Array<T & { row: number }> {
  return issues.map(issue => ({ ...issue, row: chunk.firstRowNumber + (issue.row - 2) }));
}

/**
 * One chosen file being imported. Its chunks get a stable identity, so a retry replays what is already saved. The same
 * file chosen again, or a chunk whose batch was undone, is new work: replaying the old answer would restore nothing.
 */
export class ImportRun {
  private readonly file: string = globalThis.crypto.randomUUID();
  private readonly batches = new Map<string, { kind: string; index: number }>();
  private readonly undoCount = new Map<string, number>();

  /** What makes this chunk's request different from one with the same rows. */
  identity(kind: string, index: number): [string, number] {
    return [this.file, this.undoCount.get(`${kind}:${index}`) ?? 0];
  }

  saved(batchId: string, kind: string, index: number): void {
    this.batches.set(batchId, { kind, index });
  }

  /** The chunk whose batch was undone, to be sent again; undefined when it came from another file. */
  undone(batchId: string): { kind: string; index: number } | undefined {
    const chunk = this.batches.get(batchId);
    if (!chunk) return undefined;
    this.batches.delete(batchId);
    const key = `${chunk.kind}:${chunk.index}`;
    this.undoCount.set(key, (this.undoCount.get(key) ?? 0) + 1);
    return chunk;
  }
}

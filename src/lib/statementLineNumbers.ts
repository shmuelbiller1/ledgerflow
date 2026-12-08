/**
 * B-5: the 1-based physical line on which each offset of `text` falls. `\r\n`, `\n` and a lone `\r` each end
 * one line, the same split the QIF and BAI2 readers use. `offsets` must be ascending.
 */
export function physicalLinesAt(text: string, offsets: readonly number[]): number[] {
  const lines: number[] = [];
  let line = 1;
  let position = 0;
  for (const offset of offsets) {
    for (; position < offset; position++) {
      const char = text.charCodeAt(position);
      if (char === 10 || (char === 13 && text.charCodeAt(position + 1) !== 10)) line++;
    }
    lines.push(line);
  }
  return lines;
}

/** The offset of every match of `pattern` (a global regex) in `text`, in order. */
export function matchOffsets(text: string, pattern: RegExp): number[] {
  return [...text.matchAll(pattern)].map(match => match.index ?? 0);
}

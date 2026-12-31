/** Lines of text with a key each: the same line twice (as in an email) is two lines, told apart by how often it came before. */
export function numberedLines(lines: readonly string[]): Array<{ key: string; line: string }> {
  const seen = new Map<string, number>();
  return lines.map(line => {
    const times = seen.get(line) ?? 0;
    seen.set(line, times + 1);
    return { key: times ? `${line}#${times}` : line, line };
  });
}

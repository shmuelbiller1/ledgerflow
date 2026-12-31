/** The sentence itself: without the code some answers begin with (`FORBIDDEN: …`), and without the full stop only some of them have. */
export function bareSentence(text: string): string {
  return text.trim().replace(/^[A-Z][A-Z_]{3,}: /, '').replace(/(?<!\.)\.$/, '');
}

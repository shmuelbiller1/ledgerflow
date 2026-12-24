import { startupWords } from './areas/startup';

/**
 * Names in a sentence, joined the way the screen's language joins them: "a and b and c".
 *
 * Hebrew writes its "and" onto the next word, with a maqaf only before a number or a word in
 * another alphabet, so the two shapes are two rows of the text table.
 */
export function andList(items: readonly string[]): string {
  return items.length === 0 ? '' : items.reduce((first, last) =>
    startupWords.t(/^[\u0590-\u05ff]/.test(last) ? 'andList.two' : 'andList.twoOther', { first, last }));
}

/**
 * EASY-5: hide a choice when there is only one option (one workspace, one bank account, no labels)
 * and show it again when a second one exists. Never guesses or changes which one is used.
 */
export function shouldShowChoice<T>(options: readonly T[]): boolean {
  return options.length > 1;
}

/** The options to offer in a selector: all of them only when there is a real choice. */
export function visibleChoices<T>(options: readonly T[]): readonly T[] {
  return shouldShowChoice(options) ? options : [];
}

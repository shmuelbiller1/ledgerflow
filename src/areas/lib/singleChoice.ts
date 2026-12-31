/**
 * EASY-5: hide a choice when there is only one option (one workspace, one bank account, no labels)
 * and show it again when a second one exists. Never guesses or changes which one is used.
 */
export function shouldShowChoice<T>(options: readonly T[]): boolean {
  return options.length > 1;
}

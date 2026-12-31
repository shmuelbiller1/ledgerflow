import { shortcutsWords } from '../locales/areas/shortcuts';
/** Help for the local screen and contextual handlers. */
export interface ScreenShortcutGroup { id: string; title: string; shortcuts: { keys: string; label: string }[] }
export const SCREEN_SHORTCUTS: ScreenShortcutGroup[] = [
  { id: 'related-record-details', get title() { return shortcutsWords.t('screenShortcuts.relatedRecordDetails'); }, shortcuts: [
    { keys: 'mod+Alt+E', get label() { return shortcutsWords.t('screenShortcuts.editSelectedRelatedRecordSide'); } },
    { keys: 'mod+Enter', get label() { return shortcutsWords.t('screenShortcuts.saveDetailsWhileFocusedInside'); } },
    { keys: 'Escape', get label() { return shortcutsWords.t('screenShortcuts.closeDrawerReturnCurrentForm'); } },
  ] },
  { id: 'algorithm-parameters', get title() { return shortcutsWords.t('screenShortcuts.analyticalToolParameters'); }, shortcuts: [
    { keys: 'Enter / blur', get label() { return shortcutsWords.t('screenShortcuts.applyValidTypedNumericValue'); } },
    { keys: 'Escape', get label() { return shortcutsWords.t('screenShortcuts.restoreLastAppliedNumericValue'); } },
  ] },
  { id: 'transactions', title: 'Transactions — focused grid cells', shortcuts: [
    { keys: '↑ / ↓', get label() { return shortcutsWords.t('screenShortcuts.movePreviousNextTransaction'); } },
    { keys: '← / →', get label() { return shortcutsWords.t('screenShortcuts.moveBetweenCells'); } },
    { keys: 'Home / End', get label() { return shortcutsWords.t('screenShortcuts.jumpFirstLastTransaction'); } },
    { keys: 'Tab / Shift + Tab', label: 'Leave the grid for the next / previous control (native controls keep their normal Tab behavior)' },
    { keys: 'Enter / typing', get label() { return shortcutsWords.t('screenShortcuts.startEditingFocusedCell'); } },
    { keys: 'Enter', get label() { return shortcutsWords.t('screenShortcuts.saveInlineCellEdit'); } },
    { keys: 'Escape', get label() { return shortcutsWords.t('screenShortcuts.cancelInlineCellEditClear'); } },
    { keys: 'Tab', get label() { return shortcutsWords.t('screenShortcuts.acceptFirstAccountSuggestionWhile'); } },
  ] },
  { id: 'review', get title() { return shortcutsWords.t('screenShortcuts.reviewFocusedGuess'); }, shortcuts: [
    { keys: 'J / ↓', get label() { return shortcutsWords.t('screenShortcuts.moveNextGuess'); } },
    { keys: 'K / ↑', get label() { return shortcutsWords.t('screenShortcuts.movePreviousGuess'); } },
    { keys: 'A / Enter', get label() { return shortcutsWords.t('screenShortcuts.acceptFocusedGuessMove'); } },
    { keys: 'C', get label() { return shortcutsWords.t('screenShortcuts.changeAccountFocusedGuess'); } },
    { keys: 'L', get label() { return shortcutsWords.t('screenShortcuts.setLabelFocusedGuess'); } },
    { keys: 'R', get label() { return shortcutsWords.t('screenShortcuts.saveChoiceAsRuleWhen'); } },
  ] },
  { id: 'transaction-dialog', get title() { return shortcutsWords.t('screenShortcuts.transactionEditor'); }, shortcuts: [
    { keys: 'mod+Enter', get label() { return shortcutsWords.t('screenShortcuts.saveTransaction'); } },
    { keys: 'Escape', get label() { return shortcutsWords.t('screenShortcuts.closeEditor'); } },
  ] },
  { id: 'palette', get title() { return shortcutsWords.t('screenShortcuts.commandPalette'); }, shortcuts: [
    { keys: 'Enter', get label() { return shortcutsWords.t('screenShortcuts.executeRecognizedNaturalLanguageInstruction'); } },
    { keys: 'Escape', get label() { return shortcutsWords.t('screenShortcuts.closeCommandPalette'); } },
  ] },
  { id: 'rules', get title() { return shortcutsWords.t('screenShortcuts.settingsRules'); }, shortcuts: [{ keys: 'Enter', get label() { return shortcutsWords.t('screenShortcuts.generateRuleFromFocusedAi'); } }] },
  { id: 'dimensions', get title() { return shortcutsWords.t('screenShortcuts.settingsLabels'); }, shortcuts: [{ keys: 'Enter', get label() { return shortcutsWords.t('screenShortcuts.finishEditingNodeLabelAliases'); } }] },
  { id: 'saved-views', get title() { return shortcutsWords.t('screenShortcuts.savedViews'); }, shortcuts: [{ keys: 'Enter', get label() { return shortcutsWords.t('screenShortcuts.saveNamedViewFromView'); } }] },
  { id: 'tags', get title() { return shortcutsWords.t('screenShortcuts.tagFields'); }, shortcuts: [
    { keys: 'Enter / comma', get label() { return shortcutsWords.t('screenShortcuts.addTypedTag'); } },
    { keys: 'Backspace', get label() { return shortcutsWords.t('screenShortcuts.removeLastTagWhenTag'); } },
  ] },
  { id: 'button-order', get title() { return shortcutsWords.t('screenShortcuts.yourOwnButtonOrderSide'); }, shortcuts: [
    { keys: 'Alt + ↑ / ↓', get label() { return shortcutsWords.t('screenShortcuts.moveFocusedButtonUpDown'); } },
    { keys: 'Escape', get label() { return shortcutsWords.t('screenShortcuts.putButtonYouDraggingBack'); } },
  ] },
  { id: 'amounts', get title() { return shortcutsWords.t('screenShortcuts.amountFields'); }, shortcuts: [
    { keys: '1200/12', get label() { return shortcutsWords.t('screenShortcuts.sumWorkedOut'); } },
    { keys: 'Escape', get label() { return shortcutsWords.t('screenShortcuts.sumForgotten'); } },
  ] },
  { id: 'dates', get title() { return shortcutsWords.t('screenShortcuts.dateFields'); }, shortcuts: [
    { keys: 'T', get label() { return shortcutsWords.t('screenShortcuts.dateToday'); } },
    { keys: '+ / -', get label() { return shortcutsWords.t('screenShortcuts.dateDayOn'); } },
    { keys: 'M / H', get label() { return shortcutsWords.t('screenShortcuts.dateMonthEnds'); } },
  ] },
  { id: 'dialogs', get title() { return shortcutsWords.t('screenShortcuts.dialogsNativeControls'); }, shortcuts: [
    { keys: 'Tab / Shift + Tab', get label() { return shortcutsWords.t('screenShortcuts.moveThroughControlsDialogFocus'); } },
    { keys: 'mod+Enter', get label() { return shortcutsWords.t('screenShortcuts.dialogSave'); } },
    { keys: 'Escape', get label() { return shortcutsWords.t('screenShortcuts.closeTopDialogReturnFocus'); } },
    { keys: 'Enter / Space', get label() { return shortcutsWords.t('screenShortcuts.activateFocusedButtonSpaceToggles'); } },
  ] },
];

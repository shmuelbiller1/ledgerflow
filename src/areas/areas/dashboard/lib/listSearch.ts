/**
 * "/" goes to the search box of the list on the screen (P2-56). A search box is a field of the type `search`, or one
 * beside the search icon, as every list here has it. The first one shown wins, which is the one nearest the top.
 */
export function searchBoxOnScreen(root: ParentNode = document): HTMLInputElement | null {
  const page = root.querySelector('main') ?? root;
  return [...page.querySelectorAll<HTMLInputElement>('input')].find(field => {
    if (field.disabled || field.readOnly) return false;
    if (field.type !== 'search' && !(field.type === 'text' && field.parentElement?.querySelector(':scope > svg.lucide-search'))) return false;
    return typeof field.checkVisibility !== 'function' || field.checkVisibility();
  }) ?? null;
}

/** Puts the cursor in it with the words chosen, so typing replaces them. False when this screen has no search box. */
export function goToListSearch(): boolean {
  const field = searchBoxOnScreen();
  if (!field) return false;
  field.focus();
  field.select();
  return true;
}

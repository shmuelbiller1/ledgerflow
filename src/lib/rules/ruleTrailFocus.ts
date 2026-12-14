/**
 * #1319 line 92: the `focus` a link puts in the address bar to open the rule outcome viewer on one entry. The ids
 * are the viewer's own entry ids (`invoice:<id>`, `bill:<id>`, `entity:<key>`), so the link and the viewer cannot
 * name an entry two ways. Anything else in the address bar is ignored.
 */
/** The report that reads `focus`; any other report drops it from the address and from a shared link. */
export const RULE_TRAIL_REPORT = 'rule-outcomes';

export function ruleTrailFocusId(kind: 'invoice' | 'bill', id: string): string {
  return `${kind}:${id}`;
}

const FOCUS = /^(?:invoice|bill|entity):[^\s]{1,200}$/;

export function readRuleTrailFocus(search: string): string {
  const focus = new URLSearchParams(search).get('focus') || '';
  return FOCUS.test(focus) ? focus : '';
}

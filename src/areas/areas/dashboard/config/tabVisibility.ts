import { BUSINESS_TEMPLATES } from '../lib/businessTemplates';
import { isModuleOn, moduleOfTab, type Modules } from '../lib/modules';

/** Whether a menu tab shows for this user and these switches (registry APP_TABS); a module turned off (BB-07) hides its tabs. */
export function isTabVisible(
  tab: { id?: string; requiresOwner?: boolean; isAdvanced?: boolean; developerOnly?: boolean; businessTypes?: readonly string[] },
  opts: { isOwner: boolean; isProMode: boolean; developerMode: boolean; modules?: Modules; businessType?: string | readonly string[]; showAll?: boolean },
): boolean {
  const module = moduleOfTab(tab.id);
  const kinds = typeof opts.businessType === 'string' ? [opts.businessType].filter(Boolean) : opts.businessType || [];
  // "Something else", or a kind these lists do not know, says nothing about which tools fit: then all are recommended
  const recommended = kinds.length === 0 || kinds.some(kind => kind === 'general' || !Object.hasOwn(BUSINESS_TEMPLATES, kind) || tab.businessTypes?.includes(kind)) || !tab.businessTypes || tab.businessTypes.includes('*');
  return (opts.showAll || ((!tab.isAdvanced || opts.isProMode) && recommended)) && (!tab.requiresOwner || opts.isOwner) && (!tab.developerOnly || opts.developerMode)
    && (!module || isModuleOn(opts.modules, module));
}

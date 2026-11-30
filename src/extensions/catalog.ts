/**
 * EXT-1 (Issue #1073 §5): Zero-Zod Lightweight Extension Catalog.
 *
 * Separates minimal module bootstrap descriptors (`EXTENSION_MODULE_SPECS`) from richer
 * bilingual/view metadata so `app-[hash].js` stays well under its 260 KB budget.
 */
import type {
  ExtensionBusinessType,
  ExtensionManifest,
  ExtensionMeta,
  ExtensionRecordAction,
  ExtensionRecordTab,
  ExtensionTargetEntity,
  ExtensionViews,
} from './contract';

export interface ExtensionModuleSpec {
  readonly id: string;
  readonly name: string;
  readonly about: string;
  readonly tabs: readonly string[];
  readonly defaultEnabled?: boolean;
  readonly defaultForNewWorkspace?: boolean;
  readonly dependsOn?: readonly string[];
  readonly businessTypes?: readonly ExtensionBusinessType[];
}

export const EXTENSION_MODULE_SPECS: readonly ExtensionModuleSpec[] = [
  {
    id: 'loans',
    name: 'Loans',
    about: 'Loans with their repayment schedule, posted month by month.',
    tabs: ['loans'],
    defaultEnabled: true,
    defaultForNewWorkspace: false,
    businessTypes: ['realestate'],
  },
  {
    id: 'vertical-accounting',
    name: 'Lease & Revenue Compliance',
    about: 'ASC 842 right-of-use lease capitalization and ASC 606 deferred revenue recognition.',
    tabs: [],
    defaultEnabled: true,
    defaultForNewWorkspace: true,
    businessTypes: ['realestate', 'service', 'construction'],
  },
];

export function extensionDependenciesProblem(
  modules: Record<string, boolean> | undefined | null,
  entries: readonly (ExtensionModuleSpec | ExtensionCatalogEntry | ExtensionManifest)[] = EXTENSION_MODULE_SPECS,
): string | null {
  if (!modules) return null;
  for (const entry of entries) {
    const defaultOn = 'meta' in entry ? entry.meta.defaultEnabled !== false : entry.defaultEnabled !== false;
    const enabled = entry.id in modules ? modules[entry.id] === true : defaultOn;
    if (!enabled) continue;
    const deps = 'meta' in entry ? entry.meta.dependsOn : entry.dependsOn;
    for (const depId of deps || []) {
      const depEnabled = depId in modules ? modules[depId] === true : true;
      if (!depEnabled) {
        const label = 'meta' in entry ? entry.meta.label.en : entry.name;
        return `"${label}" requires "${depId}" to remain enabled.`;
      }
    }
  }
  return null;
}

export interface ExtensionCatalogEntry {
  readonly id: string;
  readonly version: string;
  readonly meta: ExtensionMeta;
  readonly businessTypes?: readonly ExtensionBusinessType[];
  readonly views?: ExtensionViews;
}

export const LOANS_CATALOG_ENTRY: ExtensionCatalogEntry = {
  id: 'loans',
  version: '1.0.0',
  meta: {
    label: { en: 'Loans', he: 'הלוואות' },
    description: {
      en: 'Loans with their repayment schedule, posted month by month.',
      he: 'ניהול הלוואות, לוחות סילוקין ותשלומים חודשיים.',
    },
    category: 'lending',
    defaultEnabled: true,
    defaultForNewWorkspace: false,
    ownedCollections: ['loans'],
    recordCountCollection: 'loans',
  },
  businessTypes: ['realestate'],
  views: {
    sidebarTabs: [
      {
        id: 'loans',
        label: { en: 'Loans', he: 'הלוואות' },
        groupId: 'money_out',
      },
    ],
    recordActions: [
      {
        id: 'record-loan-installment',
        entity: 'loan',
        label: { en: 'Record Installment', he: 'רישום תשלום הלוואה' },
        commandName: 'loan.payment',
      },
    ],
  },
};

export const VERTICAL_ACCOUNTING_CATALOG_ENTRY: ExtensionCatalogEntry = {
  id: 'vertical-accounting',
  version: '1.0.0',
  meta: {
    label: { en: 'Lease & Revenue Compliance', he: 'חכירות והכרה בהכנסה' },
    description: {
      en: 'ASC 842 right-of-use lease capitalization and ASC 606 deferred revenue recognition.',
      he: 'היוון חכירות (ASC 842) והכרה מדורגת בהכנסה נדחית (ASC 606).',
    },
    category: 'compliance',
    defaultEnabled: true,
    defaultForNewWorkspace: true,
    recordCountCollection: 'extensionRecords',
  },
  businessTypes: ['realestate', 'service', 'construction'],
  views: {
    recordTabs: [
      {
        id: 'compliance-schedule',
        entity: 'invoice',
        label: { en: 'Revenue Schedule', he: 'לוח הכרה בהכנסה' },
      },
    ],
    recordActions: [
      {
        id: 'recognize-deferred-revenue',
        entity: 'invoice',
        label: { en: 'Recognize Deferred Revenue', he: 'הכרה בהכנסה נדחית' },
        commandName: 'revenue.recognize',
      },
    ],
  },
};

export const BUILT_IN_EXTENSION_CATALOG: readonly ExtensionCatalogEntry[] = [
  LOANS_CATALOG_ENTRY,
  VERTICAL_ACCOUNTING_CATALOG_ENTRY,
];

export function getExtensionCatalogEntries(): readonly ExtensionCatalogEntry[] {
  return BUILT_IN_EXTENSION_CATALOG;
}

export function getExtensionCatalogEntry(id: string): ExtensionCatalogEntry | undefined {
  return BUILT_IN_EXTENSION_CATALOG.find(entry => entry.id === id);
}

export function isExtensionActive(
  modules: Record<string, boolean> | undefined | null,
  extensionId: string,
): boolean {
  const entry = EXTENSION_MODULE_SPECS.find(spec => spec.id === extensionId);
  const fallback = entry ? entry.defaultEnabled !== false : true;
  if (!modules || !(extensionId in modules)) return fallback;
  return modules[extensionId] === true;
}

export function activeExtensionRecordTabs(
  entity: ExtensionTargetEntity,
  modules?: Record<string, boolean> | null,
): Array<ExtensionRecordTab & { extensionId: string }> {
  const tabs: Array<ExtensionRecordTab & { extensionId: string }> = [];
  for (const entry of BUILT_IN_EXTENSION_CATALOG) {
    if (!isExtensionActive(modules, entry.id)) continue;
    for (const tab of entry.views?.recordTabs || []) {
      if (tab.entity === entity) tabs.push({ ...tab, extensionId: entry.id });
    }
  }
  return tabs;
}

export function activeExtensionRecordActions(
  entity: ExtensionTargetEntity,
  modules?: Record<string, boolean> | null,
): Array<ExtensionRecordAction & { extensionId: string }> {
  const actions: Array<ExtensionRecordAction & { extensionId: string }> = [];
  for (const entry of BUILT_IN_EXTENSION_CATALOG) {
    if (!isExtensionActive(modules, entry.id)) continue;
    for (const action of entry.views?.recordActions || []) {
      if (action.entity === entity) actions.push({ ...action, extensionId: entry.id });
    }
  }
  return actions;
}

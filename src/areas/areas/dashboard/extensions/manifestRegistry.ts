/**
 * EXT-1 (Issue #1073 §5): Browser- & Server-Safe Extension Manifest Registry.
 */
import type { ExtensionManifest } from './contract';
import {
  activeExtensionRecordActions,
  activeExtensionRecordTabs,
  BUILT_IN_EXTENSION_CATALOG,
  getExtensionCatalogEntries,
  isExtensionActive,
} from '../config/extensionRegistry';
import { extensionDependenciesProblem } from './catalog';
import { loansManifest } from './loans/manifest';
import { verticalAccountingManifest } from './verticalAccounting/manifest';

export const BUILT_IN_EXTENSION_MANIFESTS: readonly ExtensionManifest[] = [
  loansManifest,
  verticalAccountingManifest,
];

const MANIFEST_BY_ID = new Map<string, ExtensionManifest>(
  BUILT_IN_EXTENSION_MANIFESTS.map(manifest => [manifest.id, manifest]),
);

export function getExtensionManifests(): readonly ExtensionManifest[] {
  return BUILT_IN_EXTENSION_MANIFESTS;
}

export function getExtensionManifest(id: string): ExtensionManifest | undefined {
  return MANIFEST_BY_ID.get(id);
}

export {
  activeExtensionRecordActions,
  activeExtensionRecordTabs,
  BUILT_IN_EXTENSION_CATALOG,
  extensionDependenciesProblem,
  getExtensionCatalogEntries,
  isExtensionActive,
};

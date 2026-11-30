/**
 * EXT-1 (Issue #1073 §5): Browser- & Server-Safe Extension Manifest Registry.
 *
 * Contains zero `src/server/` runtime imports so client modules (`src/lib/modules.ts`,
 * `src/lib/algorithms/index.ts`, `src/config/registry.tsx`) and server services share one
 * authoritative list of vertical extension manifests.
 */
import type {
  ExtensionManifest,
  ExtensionRecordAction,
  ExtensionRecordTab,
  ExtensionTargetEntity,
} from './contract';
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

/**
 * Checks whether an extension is active given a workspace's `modules` map.
 * Missing `modules` or missing flag falls back to `manifest.meta.defaultEnabled !== false`,
 * keeping existing workspaces backward-compatible while allowing explicit disable (`false`).
 */
export function isExtensionActive(
  modules: Record<string, boolean> | undefined | null,
  extensionId: string,
): boolean {
  const manifest = MANIFEST_BY_ID.get(extensionId);
  const fallback = manifest ? manifest.meta.defaultEnabled !== false : true;
  if (!modules || !(extensionId in modules)) return fallback;
  return modules[extensionId] === true;
}

/**
 * Validates `dependsOn` constraints across extension manifests when saving workspace modules.
 * Returns a user-actionable message if an enabled extension depends on a disabled module.
 */
export function extensionDependenciesProblem(
  modules: Record<string, boolean> | undefined | null,
  manifests: readonly ExtensionManifest[] = BUILT_IN_EXTENSION_MANIFESTS,
): string | null {
  if (!modules) return null;
  for (const manifest of manifests) {
    const enabled = manifest.id in modules
      ? modules[manifest.id] === true
      : manifest.meta.defaultEnabled !== false;
    if (!enabled) continue;
    for (const depId of manifest.meta.dependsOn || []) {
      const depEnabled = depId in modules ? modules[depId] === true : true;
      if (!depEnabled) {
        return `"${manifest.meta.label.en}" requires "${depId}" to remain enabled.`;
      }
    }
  }
  return null;
}

export function activeExtensionRecordTabs(
  entity: ExtensionTargetEntity,
  modules?: Record<string, boolean> | null,
): Array<ExtensionRecordTab & { extensionId: string }> {
  const tabs: Array<ExtensionRecordTab & { extensionId: string }> = [];
  for (const manifest of BUILT_IN_EXTENSION_MANIFESTS) {
    if (!isExtensionActive(modules, manifest.id)) continue;
    for (const tab of manifest.views?.recordTabs || []) {
      if (tab.entity === entity) tabs.push({ ...tab, extensionId: manifest.id });
    }
  }
  return tabs;
}

export function activeExtensionRecordActions(
  entity: ExtensionTargetEntity,
  modules?: Record<string, boolean> | null,
): Array<ExtensionRecordAction & { extensionId: string }> {
  const actions: Array<ExtensionRecordAction & { extensionId: string }> = [];
  for (const manifest of BUILT_IN_EXTENSION_MANIFESTS) {
    if (!isExtensionActive(modules, manifest.id)) continue;
    for (const action of manifest.views?.recordActions || []) {
      if (action.entity === entity) actions.push({ ...action, extensionId: manifest.id });
    }
  }
  return actions;
}

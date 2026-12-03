/**
 * Central UI extension contribution helpers (`EXT-1`, Issue #1073 §5).
 * Imports from the zero-Zod `catalog.ts` so initial app bootstrap stays compact.
 */
export {
  activeExtensionRecordActions,
  activeExtensionRecordTabs,
  BUILT_IN_EXTENSION_CATALOG,
  getExtensionCatalogEntries,
  getExtensionCatalogEntry as getExtensionManifest,
  isExtensionActive,
} from '../extensions/catalog';

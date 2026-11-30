/**
 * Central UI extension contribution helpers (`EXT-1`, Issue #1073 §5).
 * Lives in a `.ts` module beside `registry.tsx` so Vite Fast Refresh on `registry.tsx` stays clean.
 */
export {
  activeExtensionRecordActions,
  activeExtensionRecordTabs,
  BUILT_IN_EXTENSION_MANIFESTS,
  getExtensionManifest,
  getExtensionManifests,
  isExtensionActive,
} from '../extensions/manifestRegistry';

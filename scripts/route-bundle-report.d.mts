// Types for scripts/route-bundle-report.mjs (D-62), so the unit test imports it typed.
export interface ManifestChunk { file: string; src?: string; isEntry?: boolean; isDynamicEntry?: boolean; imports?: string[]; dynamicImports?: string[]; css?: string[] }
export type Manifest = Record<string, ManifestChunk>;
export interface Route { tab: string; module: string }
export interface RouteSize extends Route { gzipBytes: number; ownBytes: number; files: number; missing?: boolean }
export function registryRoutes(source: string): Route[];
export function manifestKey(manifest: Manifest, module: string): string | null;
export function staticClosure(manifest: Manifest, start: string): Set<string>;
export function filesOf(manifest: Manifest, keys: Iterable<string>): Set<string>;
export function routeSizes(manifest: Manifest, routes: Route[], sizeOf: (file: string) => number): RouteSize[];
export function markdownTable(rows: RouteSize[]): string;

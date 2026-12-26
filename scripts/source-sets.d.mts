export interface SourceOptions {
  includeTests?: boolean;
  includeGenerated?: boolean;
  includeDeclarations?: boolean;
}

export type SourceRole = 'server' | 'screen' | 'shared' | 'none';

export interface SourceClass {
  kind: 'test' | 'generated' | 'locale' | 'extension' | 'kernel' | 'ui' | 'area' | 'legacy' | 'unknown';
  role: SourceRole;
  place: string;
  area?: string;
  layer?: 'shared' | 'screen' | 'server';
}

export const AREA_NAMES: readonly string[];
export const LEGACY_ROOTS: readonly string[];
export function isSourceFile(file: string): boolean;
export function isTestFile(file: string): boolean;
export function isDeclarationFile(file: string): boolean;
export function isGeneratedFile(file: string): boolean;
export function compareSourcePaths(a: string, b: string): number;
export function classifySourceFile(file: string): SourceClass;
export function allSourceFiles(root?: string, options?: SourceOptions): string[];
export function allServerFiles(root?: string, options?: SourceOptions): string[];
export function allApiFiles(root?: string, options?: SourceOptions): string[];
export function serverEntryFiles(root?: string): string[];
export function allServerFilesWithEntry(root?: string, options?: SourceOptions): string[];
export function sourceFilesForLegacyRoots(root?: string, folders?: string[], options?: SourceOptions): string[];
export function mapLegacyFileToFinalHome(file: string): string;
export function allRouteFiles(root?: string, options?: SourceOptions): string[];
export function allCommandFiles(root?: string, options?: SourceOptions): string[];
export function allGeneratedFiles(root?: string): string[];
export function allReportScreenFiles(root?: string, options?: SourceOptions): string[];
export function allTaxFiles(root?: string, options?: SourceOptions): string[];
export function allDataTypeFiles(root?: string, options?: SourceOptions): string[];
export function allUnitTestFiles(root?: string, extraDirs?: string[]): string[];
export function serverSourceFiles(root?: string): string[];
export function allScreenFiles(root?: string, options?: SourceOptions): string[];
export function allSharedCodeFiles(root?: string, options?: SourceOptions): string[];
export function allBrowserApiCallerFiles(root?: string): string[];
export function allBrowserDatabaseFiles(root?: string): string[];
export function legacyFilesUnder(root: string, folders: string[]): string[];
export function unclassifiedSourceFiles(root?: string): string[];
export function sourceSetCounts(root?: string): {
  allSource: number;
  server: number;
  serverWithEntry: number;
  screens: number;
  shared: number;
  apiCallers: number;
  browserDatabase: number;
  unclassified: number;
  legacySharedRoots: number;
};

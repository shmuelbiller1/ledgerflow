import type { BuildOptions, Plugin } from 'esbuild';

export function importsAtStart(source: string, keep?: (path: string) => boolean): string;
export function importsAtStartPlugin(build?: { serverless?: boolean }): Plugin;
export function serverBuild(build?: { serverless?: boolean }): BuildOptions;

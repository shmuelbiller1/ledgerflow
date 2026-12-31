import fs from 'node:fs';
import path from 'node:path';

/** Shared file scan helpers for the area walk guard tests. */
export const root = process.cwd();
export const rel = (file: string) => path.relative(root, file).split(path.sep).join('/');
export const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
export const exists = (file: string) => fs.existsSync(path.join(root, file));
export const readdir = (dir: string) => fs.readdirSync(path.join(root, dir));

export function walk(dir: string): string[] {
  const full = path.join(root, dir);
  if (!fs.existsSync(full)) return [];
  return fs.readdirSync(full, { withFileTypes: true }).flatMap(entry => {
    const child = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(child) : /\.(tsx|ts)$/.test(entry.name) ? [child] : [];
  });
}

export function countByFile(files: string[], countIn: (source: string, file: string) => number): Record<string, number> {
  const leftovers: Record<string, number> = {};
  for (const file of files) {
    const count = countIn(read(file), file);
    if (count) leftovers[rel(file)] = count;
  }
  return leftovers;
}

export function filesWhere(files: string[], predicate: (source: string, file: string) => boolean): string[] {
  return files.filter(file => predicate(read(file), file)).map(rel);
}

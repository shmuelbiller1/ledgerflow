import fs from 'node:fs';
import path from 'node:path';
import { allDataTypeFiles } from '../../../scripts/source-sets.mjs';

/**
 * The text of every data type: src/types.ts plus the area files it re-exports (src/model/*.ts,
 * F-10). Tests that look for an interface or a field read this.
 */
export function typesSource(root = process.cwd()): string {
  const files = allDataTypeFiles(root, { includeTests: true, includeGenerated: false, includeDeclarations: false })
    .filter(file => file.endsWith('.ts'));
  return files.map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
}

import fs from 'node:fs'; import path from 'node:path'; import { importEdges } from './import-edges.mjs'; import { resolveImportPath, expandGlob } from './module-graph.mjs';
const seen = new Set(); const todo = [path.resolve('src/main.tsx')];
while (todo.length) { const f = todo.pop(); if (seen.has(f)) continue; seen.add(f); if (!/\.(tsx?|mjs|js)$/.test(f)) continue; const src = fs.readFileSync(f, 'utf8'); for (const e of importEdges(f, src)) { const s = typeof e === 'string' ? e : (e.source ?? e.specifier ?? e.path); if (e.typeOnly || e.kind === 'type') continue; const r = s && resolveImportPath(f, s); if (r) todo.push(r); } }
fs.writeFileSync('/tmp/w/reach.txt', [...seen].map(f => path.relative(process.cwd(), f)).join('\n')); console.log(seen.size);

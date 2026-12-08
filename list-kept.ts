import { execFileSync } from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path'; import ignore from 'ignore';
const ROOT = process.argv[2];
const ig = ignore().add(fs.readFileSync(path.join(ROOT, '.vercelignore'), 'utf8'));
const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').map(s => s.trim()).filter(Boolean);
const kept = ig.filter(tracked);
process.stdout.write(kept.sort().join('\n'));

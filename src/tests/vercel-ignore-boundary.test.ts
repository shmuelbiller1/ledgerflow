import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { describe, it } from 'node:test';
import ignore from 'ignore';
import ts from 'typescript';
import { renderCommandArtifacts } from '../../scripts/generate-commands';

const ROOT = process.cwd();

const TYPE_ONLY_MODELS = new Set([
  'src/model/ledger.ts',
  'src/model/documents.ts',
  'src/model/workspace.ts',
  'src/model/operations.ts',
]);

/**
 * (#1232) Generated command artifacts. `npm run build` regenerates these from the command registry
 * before Vite/esbuild read them, so the committed copies are not build inputs for Vercel; keeping
 * them out of the upload is what holds the deployment context under its limit without excluding a
 * runtime asset. The generator is one of the build's own steps (asserted below), and the committed
 * bytes stay pinned by src/tests/commands-generated.test.ts, so a stale commit still fails CI.
 */
const BUILD_TIME_GENERATED_DIRS = [
  'src/lib/commandSchemas.generated/',
  'src/lib/commandManifests.generated/',
];

const BUILD_TIME_GENERATED_FILES = new Set([
  'assistant/systemPrompt.generated.ts',
  'sdk/commands.generated.ts',
  'src/lib/commands.generated.ts',
]);

const isBuildTimeGenerated = (relPath: string) =>
  BUILD_TIME_GENERATED_FILES.has(relPath)
  || BUILD_TIME_GENERATED_DIRS.some(dir => relPath.startsWith(dir));

function loadVercelIgnore(): ignore.Ignore {
  const raw = fs.readFileSync(path.join(ROOT, '.vercelignore'), 'utf8');
  return ignore().add(raw);
}

function getTrackedFiles(): string[] {
  return execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim())
    .filter((file) => Boolean(file) && fs.existsSync(path.join(ROOT, file)));
}

function resolveRelativeTarget(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const cleanSpec = specifier.split('?')[0].split('#')[0];
  const baseAbs = path.resolve(ROOT, path.dirname(fromFile), cleanSpec);
  const candidates = [
    baseAbs,
    `${baseAbs}.ts`,
    `${baseAbs}.tsx`,
    `${baseAbs}.js`,
    `${baseAbs}.mjs`,
    `${baseAbs}.cjs`,
    `${baseAbs}.json`,
    `${baseAbs}.css`,
    path.join(baseAbs, 'index.ts'),
    path.join(baseAbs, 'index.tsx'),
    path.join(baseAbs, 'index.js'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return path.relative(ROOT, candidate).split(path.sep).join('/');
    }
  }
  return null;
}

describe('.vercelignore deployment context boundary', () => {
  it('retains every required build/runtime entrypoint and vercel.json includeFiles asset', () => {
    const ig = loadVercelIgnore();
    const vercelConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8')) as {
      functions?: Record<string, { includeFiles?: string }>;
    };

    const requiredFiles = [
      'package.json',
      'package-lock.json',
      '.npmrc',
      'vercel.json',
      'supabase-config.json',
      'index.html',
      'vite.config.ts',
      'tsconfig.json',
      'tsconfig.node.json',
      'server.ts',
      'api/index.mjs',
      'scripts/vercel-csp.ts',
      // Runs first in npm run build.
      'scripts/generate-supabase-config.mjs',
      'scripts/build-server.mjs',
      // Written by that script and imported by the browser, server and CSP.
      'src/config/supabaseProject.ts',
      'src/main.tsx',
      'src/App.tsx',
      'src/index.css',
      'public/apple-touch-icon.png',
      'public/robots.txt',
      'public/pwa-192x192.png',
      'public/pwa-512x512.png',
      'src/server/assets/fonts/DejaVuSans.ttf',
      'src/server/assets/fonts/DejaVuSans-Bold.ttf',
      // The generator recreates command artifacts before Vite/esbuild consume them.
      'scripts/generate-commands.ts',
      // The compatibility seed is a required generator input, not generated output.
      'scripts/command-fragment-ids.json',
      // G-22: vite.config.ts imports it to write screen-text-coverage.json beside the app.
      'scripts/screen-text-coverage.ts',
      // Unpacks the browser-only Hebrew screen columns before Vite reads them.
      'scripts/locale-pack.mjs',
      'src/locales/he-browser-columns.br',
      'src/server/commands/defaultRegistry.ts',
      'src/server/services/assistantToolDefinitions.ts',
      // The generator compiles this Markdown into the shipped assistant prompt.
      'assistant/SYSTEM_PROMPT.md',
    ];

    for (const relPath of requiredFiles) {
      assert.equal(
        fs.existsSync(path.join(ROOT, relPath)),
        true,
        `Expected required deployment input ${relPath} to exist`,
      );
      assert.equal(
        ig.ignores(relPath),
        false,
        `Required deployment input ${relPath} must NOT be excluded by .vercelignore`,
      );
    }

    const fontGlob = vercelConfig.functions?.['api/index.mjs']?.includeFiles;
    assert.equal(fontGlob, 'src/server/assets/fonts/**');
    for (const fontFile of fs.readdirSync(path.join(ROOT, 'src/server/assets/fonts'))) {
      const rel = `src/server/assets/fonts/${fontFile}`;
      assert.equal(ig.ignores(rel), false, `Bundled PDF font ${rel} must NOT be excluded by .vercelignore`);
    }
  });

  it('never excludes any module reachable from frontend, backend, serverless, or CSP build entrypoints', () => {
    const ig = loadVercelIgnore();
    const entrypoints = [
      'src/main.tsx',
      'server.ts',
      'api/index.mjs',
      'vite.config.ts',
      'scripts/vercel-csp.ts',
      // (#1232) The build's own generator and its dependencies must be uploaded.
      'scripts/generate-commands.ts',
    ];

    const visited = new Set<string>();
    const queue = [...entrypoints];
    const specifierPattern =
      /(?:import|export)\s+(?:type\s+)?(?:[\w*\s{},]+\s+from\s+)?['"]([^'"]+)['"]|(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);

      // Model files are checked separately for type-only declarations and edges.
      if (TYPE_ONLY_MODELS.has(current)) continue;

      // Generated artifacts are recreated before Vite/esbuild consume them.
      if (isBuildTimeGenerated(current)) continue;

      assert.equal(
        ig.ignores(current),
        false,
        `Reachable build/runtime module ${current} is excluded by .vercelignore`,
      );

      if (!/\.(?:[cm]?[jt]sx?)$/.test(current)) continue;

      const source = fs.readFileSync(path.join(ROOT, current), 'utf8');

      for (const match of source.matchAll(specifierPattern)) {
        const spec = match[1] ?? match[2];
        if (!spec) continue;

        // build/api.cjs is generated during npm run build.
        if (current === 'api/index.mjs' && spec === '../build/api.cjs') continue;

        const resolved = resolveRelativeTarget(current, spec);
        if (resolved && !visited.has(resolved)) {
          queue.push(resolved);
        }
      }
    }

    assert.ok(visited.size > 1000, `Expected >1000 reachable build modules, found ${visited.size}`);
  });

  it('ships every Spanish locale column and regenerates the packed Hebrew browser columns', () => {
    const ig = loadVercelIgnore();

    const spanishDir = path.join(ROOT, 'src', 'locales', 'es');
    const spanishFiles = fs.readdirSync(spanishDir).filter(file => file.endsWith('.json'));
    assert.ok(spanishFiles.length > 100, `Expected the Spanish screen columns on disk, found ${spanishFiles.length}`);
    for (const file of spanishFiles) {
      const rel = `src/locales/es/${file}`;
      assert.equal(ig.ignores(rel), false, `Spanish menu column ${rel} must ship in the Vercel build`);
    }

    const archivePath = 'src/locales/he-browser-columns.br';
    assert.equal(ig.ignores(archivePath), false, `${archivePath} must stay in the deployment context`);
    assert.equal(ig.ignores('scripts/locale-pack.mjs'), false, 'scripts/locale-pack.mjs must stay in the deployment context');
    const archive = JSON.parse(zlib.brotliDecompressSync(fs.readFileSync(path.join(ROOT, archivePath))).toString('utf8')) as {
      version?: number;
      files?: Record<string, string>;
    };
    assert.equal(archive.version, 1);
    const packed = archive.files ?? {};

    const ignoredHebrew = getTrackedFiles().filter(
      file => /^src\/locales\/he\/[^/]+\.json$/.test(file) && ig.ignores(file),
    );
    assert.deepEqual(
      ignoredHebrew.map(file => path.basename(file, '.json')).sort(),
      Object.keys(packed).sort(),
      'the Hebrew locale files kept out of the context must be exactly the ones packed in the archive',
    );
    for (const [area, text] of Object.entries(packed)) {
      const rel = `src/locales/he/${area}.json`;
      assert.equal(
        fs.readFileSync(path.join(ROOT, rel), 'utf8'),
        text,
        `${rel} differs from ${archivePath} — run node scripts/locale-pack.mjs --pack`,
      );
    }

    const build = (JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    }).scripts.build;
    const unpackAt = build.indexOf('scripts/locale-pack.mjs');
    assert.ok(unpackAt >= 0, 'npm run build must unpack the Hebrew columns before Vite reads them');
    for (const consumer of ['vite build', 'scripts/build-server.mjs']) {
      assert.ok(unpackAt < build.indexOf(consumer), `scripts/locale-pack.mjs must run before \`${consumer}\``);
    }

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerflow-locale-pack-'));
    try {
      for (const relative of ig.filter(getTrackedFiles())) {
        const destination = path.join(directory, relative);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(path.join(ROOT, relative), destination);
      }
      for (const area of Object.keys(packed)) {
        assert.equal(
          fs.existsSync(path.join(directory, 'src/locales/he', `${area}.json`)),
          false,
          `${area} must be absent before the unpack`,
        );
      }
      execFileSync(process.execPath, ['scripts/locale-pack.mjs'], {
        cwd: directory,
        env: { ...process.env, NODE_ENV: 'test' },
        timeout: 30_000,
        stdio: 'pipe',
      });
      for (const [area, text] of Object.entries(packed)) {
        assert.equal(
          fs.readFileSync(path.join(directory, 'src/locales/he', `${area}.json`), 'utf8'),
          text,
          `${area} must unpack identically from the filtered deployment context`,
        );
      }
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('regenerates every generated command artifact it leaves out of the context', () => {
    const ig = loadVercelIgnore();
    const files = renderCommandArtifacts();
    const generated = getTrackedFiles().filter(isBuildTimeGenerated);

    assert.ok(
      generated.length > 100,
      `Expected the generated command artifacts to be tracked, found ${generated.length}`,
    );

    for (const relPath of generated) {
      assert.equal(
        ig.ignores(relPath),
        true,
        `${relPath} must stay out of the uploaded context (#1232)`,
      );
      assert.ok(
        relPath in files,
        `${relPath} is committed but the generator no longer writes it; run npm run commands:generate`,
      );
    }

    // The build must regenerate artifacts before either consumer reads them.
    const build = (
      JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
      }
    ).scripts.build;

    const generatorAt = build.indexOf('scripts/generate-commands.ts');

    assert.ok(
      generatorAt >= 0,
      'npm run build must run the command generator',
    );

    for (const consumer of ['vite build', 'scripts/build-server.mjs']) {
      assert.ok(
        generatorAt < build.indexOf(consumer),
        `the command generator must run before \`${consumer}\` in npm run build`,
      );
    }
  });

  it('bootstraps all generated artifacts from only the filtered deployment context in a fresh process', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerflow-deploy-context-'));

    try {
      const kept = loadVercelIgnore().filter(getTrackedFiles());

      for (const relative of kept) {
        const destination = path.join(directory, relative);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(path.join(ROOT, relative), destination);
      }

      fs.symlinkSync(
        path.join(ROOT, 'node_modules'),
        path.join(directory, 'node_modules'),
        'dir',
      );

      for (const relative of [
        ...BUILD_TIME_GENERATED_FILES,
        ...BUILD_TIME_GENERATED_DIRS,
      ]) {
        assert.equal(
          fs.existsSync(path.join(directory, relative)),
          false,
          `${relative} must genuinely be absent before generation`,
        );
      }

      execFileSync(
        process.execPath,
        ['--import', 'tsx', 'scripts/generate-commands.ts'],
        {
          cwd: directory,
          env: { ...process.env, NODE_ENV: 'test' },
          timeout: 30_000,
          stdio: 'pipe',
        },
      );

      for (const [relative, expected] of Object.entries(renderCommandArtifacts())) {
        assert.equal(
          fs.readFileSync(path.join(directory, relative), 'utf8'),
          expected,
          `${relative} must regenerate identically from clean deployment input`,
        );
      }
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('the generator does not depend on the generated files excluded from its own input', () => {
    const queue = ['scripts/generate-commands.ts'];
    const visited = new Set<string>();

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);

      assert.equal(
        isBuildTimeGenerated(current),
        false,
        `Generator needs excluded output ${current} before it can regenerate it`,
      );

      if (!/\.(?:[cm]?[jt]sx?)$/.test(current)) continue;

      const ast = ts.createSourceFile(
        current,
        fs.readFileSync(path.join(ROOT, current), 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );

      const add = (specifier: string) => {
        const resolved = resolveRelativeTarget(current, specifier);
        if (resolved && !visited.has(resolved)) queue.push(resolved);
      };

      const visit = (node: ts.Node) => {
        if (
          ts.isImportDeclaration(node)
          && !node.importClause?.isTypeOnly
          && ts.isStringLiteral(node.moduleSpecifier)
        ) {
          add(node.moduleSpecifier.text);
        }

        if (
          ts.isExportDeclaration(node)
          && !node.isTypeOnly
          && node.moduleSpecifier
          && ts.isStringLiteral(node.moduleSpecifier)
        ) {
          add(node.moduleSpecifier.text);
        }

        if (
          ts.isCallExpression(node)
          && (
            node.expression.kind === ts.SyntaxKind.ImportKeyword
            || node.expression.getText(ast) === 'require'
          )
          && node.arguments[0]
          && ts.isStringLiteral(node.arguments[0])
        ) {
          add(node.arguments[0].text);
        }

        ts.forEachChild(node, visit);
      };

      visit(ast);
    }
  });

  it('excludes only type-only models and refuses runtime imports or side effects in them', () => {
    const ig = loadVercelIgnore();

    for (const file of TYPE_ONLY_MODELS) {
      assert.equal(
        ig.ignores(file),
        true,
        `${file} must stay outside the build context`,
      );

      const ast = ts.createSourceFile(
        file,
        fs.readFileSync(path.join(ROOT, file), 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );

      for (const statement of ast.statements) {
        assert.ok(
          ts.isInterfaceDeclaration(statement)
          || ts.isTypeAliasDeclaration(statement)
          || (
            ts.isImportDeclaration(statement)
            && statement.importClause?.isTypeOnly
          ),
          `${file}: runtime statement added`,
        );
      }
    }

    // Every static or dynamic edge into these modules must be explicitly type-only.
    // Check all tracked build source, not just the current entrypoint graph.
    for (const file of getTrackedFiles().filter(
      f => /\.[cm]?[jt]sx?$/.test(f) && !ig.ignores(f),
    )) {
      const ast = ts.createSourceFile(
        file,
        fs.readFileSync(path.join(ROOT, file), 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );

      const visit = (node: ts.Node) => {
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
          && node.moduleSpecifier
          && ts.isStringLiteral(node.moduleSpecifier)
        ) {
          const target = resolveRelativeTarget(file, node.moduleSpecifier.text);

          if (target && TYPE_ONLY_MODELS.has(target)) {
            assert.ok(
              ts.isImportDeclaration(node)
                ? node.importClause?.isTypeOnly
                : node.isTypeOnly,
              `${file}: runtime edge to ${target}`,
            );
          }
        }

        if (
          ts.isCallExpression(node)
          && (
            node.expression.kind === ts.SyntaxKind.ImportKeyword
            || node.expression.getText(ast) === 'require'
          )
          && node.arguments.length
          && ts.isStringLiteral(node.arguments[0])
        ) {
          const target = resolveRelativeTarget(file, node.arguments[0].text);

          assert.ok(
            !target || !TYPE_ONLY_MODELS.has(target),
            `${file}: dynamic runtime edge to ${target}`,
          );
        }

        ts.forEachChild(node, visit);
      };

      visit(ast);
    }
  });

  it('excludes non-runtime documentation, generated indexes, audits, screenshots, migrations, and tests', () => {
    const ig = loadVercelIgnore();

    const mustIgnore = [
      'docs/CODE_ATLAS.jsonl',
      'docs/CODE_ATLAS_VALIDATION.md',
      'docs/COORDINATION.md',
      'docs/help/overview.md',
      'docs/verification/images/d85/before-dashboard-1280-light.png',
      'audit/BACKEND_FUNCTIONALITY_MAP.csv',
      'audit/EVERY_UI_ACTION_MAP.csv',
      'audit/COMPLETE_FILE_INVENTORY.csv',
      'archive/add_edit_mode.cjs',
      'e2e/smoke.spec.ts',
      'e2e/__screenshots__/dashboard-1280-light-chromium-linux.png',
      'src/tests/server-bundle-boundary.test.ts',
      'src/lib/receiptFixtures.ts',
      'src/lib/decimalRounding.test.ts',
      'src/server/utils/safeFetch.test.ts',
      'supabase/migrations/20260925000000_workspace_fields.sql',
      'supabase/tests/rls.test.sql',
      '.github/workflows/ci.yml',
      '.husky/pre-commit',
      'sdk/index.ts',
      'scripts/code-atlas.mjs',
      'scripts/quality-metrics.ts',
      'tsconfig.node.tsbuildinfo',
      '.env',
      '.env.local',
      '.env.example',
      'AGENTS.md',
      'src/AGENTS.md',
      'CLAUDE.md',
      'CURRENT_WORK.md',
      'eslint.config.js',
      'playwright.config.ts',
      'playwright.browser.config.ts',
      '.dockerignore',
      'Dockerfile.dev',
      'docker-compose.yml',
      '.gitleaks.toml',
      '.sonarcloud.properties',
      '.vercelignore',
      '.gitignore',
      'security-kev-exceptions.json',
      'src/vite-env.d.ts',
      'src/server/services/bidi-js.d.ts',
      'stryker.config.json',
      'quality-baseline.json',
    ];

    for (const relPath of mustIgnore) {
      assert.equal(
        ig.ignores(relPath),
        true,
        `Non-build/non-runtime artifact ${relPath} should be excluded by .vercelignore`,
      );
    }

    const tracked = getTrackedFiles();
    const kept = ig.filter(tracked);
    const keptBytes = kept.reduce(
      (sum, rel) => sum + fs.statSync(path.join(ROOT, rel)).size,
      0,
    );

    // 9 Dec (#1277, owner sign-off): C-99's runtime code (~35 KB) took the context past 20 MiB with
    // nothing non-runtime left to cut (owner, 8 Dec: cut first, raise only when there is no good cut).
    // Owner-approved internal safety ceiling (10 Dec), not a Vercel provider limit.
    console.log(`Filtered deployment context: ${(keptBytes / 1048576).toFixed(2)} / 30 MiB`);
    assert.ok(
      keptBytes < 30 * 1024 * 1024,
      `Expected filtered Vercel context < 30 MiB, got ${(keptBytes / 1048576).toFixed(2)} MiB`,
    );
  });

  it('keeps TypeScript incremental build caches out of the repository root', () => {
    const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
    assert.match(gitignore, /^\*\.tsbuildinfo$/m);

    const nodeTsConfig = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'tsconfig.node.json'), 'utf8'),
    ) as {
      compilerOptions?: {
        tsBuildInfoFile?: string;
        outDir?: string;
      };
    };

    assert.match(
      nodeTsConfig.compilerOptions?.tsBuildInfoFile ?? '',
      /^\.\/node_modules\/\.cache\//,
    );

    assert.equal(
      fs.existsSync(path.join(ROOT, 'tsconfig.node.tsbuildinfo')),
      false,
    );
  });
});
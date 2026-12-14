import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { basename } from "node:path";
import { build } from "esbuild";
import { taxMutationGroups } from "./tax-mutation-groups.mjs";

// D-63: the tax-return and line-tax mutation run (stryker.tax.config.mjs). Same approach as
// scripts/test-money-mutation.mjs: every Stryker sandbox keeps the same instrumented source and only
// changes the active-mutant variable, so the tests are bundled once and the bundle is reused while
// none of its inputs changed. Only these hand-worked suites run, never the whole unit suite.
const returns = [
  "src/tests/tax-mutation-gold.test.ts",
  "src/tests/il-vat-return.test.ts",
  "src/tests/il-vat-foreign-currency-928.test.ts",
  "src/tests/us-sales-tax-return.test.ts",
  "src/tests/minor-units-844.test.ts",
  "src/tests/t08-late-changes.test.ts",
  "src/tests/resolve-line-tax.test.ts",
  "src/tests/resolve-line-tax-properties.test.ts",
  "src/tests/audit-tx01-export-vat-treatment.test.ts",
  "src/tests/il-vat-areas.test.ts",
  "src/tests/us-state-sales-tax.test.ts",
  // D-36 step 2: VAT and sales tax by country, withholding, use tax, Israel's allocation and the rules engine
  "src/tests/tax-mutation-gold-d36.test.ts",
  "src/tests/il-eilat-area-facts.test.ts",
  "src/tests/uk-vat.test.ts",
  "src/tests/uk-vat-schemes.test.ts",
  "src/tests/eu-vat.test.ts",
  "src/tests/eu-reverse-charge.test.ts",
  "src/tests/ca-sales-tax.test.ts",
  "src/tests/audit-ca01-hst-history.test.ts",
  "src/tests/withholding-at-source.test.ts",
  "src/tests/us-use-tax.test.ts",
  "src/tests/audit-ut01-ut02-dated-use-tax.test.ts",
  "src/tests/audit-ar02-ar03-il-allocation.test.ts",
  "src/tests/iss161-rule-override-order.test.ts",
  "src/tests/registration-thresholds.test.ts",
  "src/tests/il-withholding-defaults.test.ts",
  "src/tests/il-import-services.test.ts",
  "src/tests/rules-engine-properties.test.ts",
  "src/tests/tax-rule-packs.test.ts",
  "src/tests/rule-graph.test.ts",
  "src/tests/entity-filings.test.ts",
];
// D-36 step 3 (stryker.tax-rules.config.mjs, LF_TAX_MUTATION_SET=rules): the rules engine and the other
// country tables, with only the suites that read them, so its own job stays well inside the hour.
const rules = [
  "src/tests/tax-mutation-gold-d36-rules.test.ts",
  "src/tests/tax-mutation-gold-d36-il-withholding.test.ts",
  "src/tests/tax-mutation-gold-d36-ca-eu.test.ts",
  "src/tests/tax-mutation-gold-d36-use-tax.test.ts",
  "src/tests/rules-engine-properties.test.ts",
  "src/tests/iss161-rule-override-order.test.ts",
  "src/tests/rule-graph.test.ts",
  "src/tests/tax-rule-packs.test.ts",
  "src/tests/entity-filings.test.ts",
  "src/tests/registration-thresholds.test.ts",
  "src/tests/ca-sales-tax.test.ts",
  "src/tests/audit-ca01-hst-history.test.ts",
  "src/tests/eu-vat.test.ts",
  "src/tests/eu-reverse-charge.test.ts",
  "src/tests/withholding-at-source.test.ts",
  "src/tests/il-withholding-defaults.test.ts",
  "src/tests/us-use-tax.test.ts",
  "src/tests/audit-ut01-ut02-dated-use-tax.test.ts",
  "src/tests/audit-ar02-ar03-il-allocation.test.ts",
];
// D-36 (rest): the eight groups of stryker.tax-d36.config.mjs, each with its own suites (scripts/tax-mutation-groups.mjs).
const requested = process.env.LF_TAX_MUTATION_SET || "returns";
const group = taxMutationGroups[requested];
if (!group && requested !== "rules" && requested !== "returns") throw new Error(`Unknown LF_TAX_MUTATION_SET "${requested}"`);
const set = group ? requested : requested === "rules" ? "rules" : "returns";
const entries = group ? group.tests : set === "rules" ? rules : returns;
const directory = group ? `work/mutation/tax-${set}-test-bundles` : set === "rules" ? "work/mutation/tax-rules-test-bundles" : "work/mutation/tax-test-bundles";
const manifestPath = `${directory}/inputs.json`;
const bundled = entries.map((entry) => `${directory}/${basename(entry, ".ts")}.mjs`);
const digest = async (path) => createHash("sha256").update(await readFile(path)).digest("hex");

let inputs;
try {
  inputs = JSON.parse(await readFile(manifestPath, "utf8"));
} catch {
  /* first run */
}
const reusable =
  inputs &&
  (
    await Promise.all(
      Object.entries(inputs).map(async ([path, expected]) => {
        try {
          return (await digest(path)) === expected;
        } catch {
          return false;
        }
      }),
    )
  ).every(Boolean);
if (!reusable) {
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(`${directory}-build-`);
  const result = await build({
    entryPoints: entries,
    outdir: staging,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    metafile: true,
  });
  const paths = [...Object.keys(result.metafile.inputs), "package.json", "package-lock.json", "scripts/test-tax-mutation.mjs", "scripts/tax-mutation-groups.mjs"];
  inputs = Object.fromEntries(await Promise.all(paths.map(async (path) => [path, await digest(path)])));
  // parallel runners may publish identical bundles; atomic renames prevent partial reads
  for (const file of bundled) await rename(`${staging}/${basename(file)}`, file);
  await writeFile(`${staging}/inputs.json`, JSON.stringify(inputs));
  await rename(`${staging}/inputs.json`, manifestPath);
  await rm(staging, { recursive: true });
}
// The D-36 groups run every bundle in one process: Stryker runs the suites once per mutant, and starting a process per
// file was most of each run. The flag was renamed in Node 23 (CI runs Node 24).
const isolation = group ? [Number(process.versions.node.split(".")[0]) >= 23 ? "--test-isolation=none" : "--experimental-test-isolation=none"] : [];
const child = spawn(process.execPath, ["--test", ...isolation, ...bundled], { stdio: "inherit", env: process.env });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("error", (error) => {
  console.error(error);
  process.exitCode = 1;
});
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});

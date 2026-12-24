import fs from 'fs';
import path from 'path';
import { computeQualityMetrics, QualityMetrics } from './quality-metrics.js';

const baselinePath = path.join(process.cwd(), 'quality-baseline.json');

function updateBaseline() {
  const currentMetrics = computeQualityMetrics();
  // A baseline that cannot be read, or lacks a number, is repaired by a person: starting over from what is there now
  // would allow everything the change added. `--new-metric` is for the change that adds a number to quality-metrics.ts.
  let baseline: Partial<QualityMetrics>;
  try {
    baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8')) as Partial<QualityMetrics>;
  } catch (error) {
    throw new Error(`quality-baseline.json cannot be read (${error instanceof Error ? error.message : String(error)}). Take the version of origin/main: git checkout origin/main -- quality-baseline.json`, { cause: error });
  }
  const unknown = Object.keys(currentMetrics).filter(key => typeof baseline[key as keyof QualityMetrics] !== 'number');
  if (unknown.length && !process.argv.includes('--new-metric')) {
    throw new Error(`quality-baseline.json has no number for ${unknown.join(', ')}. Take them from origin/main; only for a metric this change adds: npm run ratchet:update -- --new-metric`);
  }

  const newBaseline: Partial<QualityMetrics> = { ...baseline };
  let updated = false;

  for (const key of Object.keys(currentMetrics) as (keyof QualityMetrics)[]) {
    const currentVal = currentMetrics[key];
    const baselineVal = baseline[key] ?? Infinity;

    if (currentVal < baselineVal) {
      console.log(`Ratchet improved for ${key}: ${baselineVal} -> ${currentVal}`);
      newBaseline[key] = currentVal;
      updated = true;
    } else if (baselineVal === Infinity) {
      newBaseline[key] = currentVal;
      updated = true;
    }
  }

  if (updated) {
    // the newline matters: without it every run shows a `\ No newline at end of file` diff on a file
    // that is otherwise unchanged
    fs.writeFileSync(baselinePath, `${JSON.stringify(newBaseline, null, 2)}\n`);
    console.log('quality-baseline.json updated!');
  } else {
    console.log('No ratchet improvements detected. Baseline remains unchanged.');
  }
}

try { updateBaseline(); } catch (error) { console.error(error instanceof Error ? error.message : error); process.exit(1); }

/**
 * Configuration for the nightly long-run workflow.
 * CI keeps its fixed 30-step model depth and fixed seeds. The nightly workflow sets
 * LF_LONG_RUN_STEPS=200 and a new LF_LONG_RUN_SEED for each run.
 */
export const CI_MODEL_STEPS = 30;
export const NIGHTLY_MODEL_STEPS = 200;
export const DEFAULT_MODEL_SEED = 20261231;

function positiveInteger(raw: string | undefined, fallback: number): number {
  if (!raw || !/^\d+$/.test(raw.trim())) return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function longRunSteps(env: NodeJS.ProcessEnv = process.env): number {
  return positiveInteger(env.LF_LONG_RUN_STEPS, CI_MODEL_STEPS);
}

export function longRunSeed(defaultSeed: number, env: NodeJS.ProcessEnv = process.env): number {
  return positiveInteger(env.LF_LONG_RUN_SEED, defaultSeed);
}

export function modelSteps(env: NodeJS.ProcessEnv = process.env): number {
  return longRunSteps(env);
}

export function modelSeed(defaultSeed: number, env: NodeJS.ProcessEnv = process.env): number {
  return longRunSeed(defaultSeed, env);
}

export function modelOptions(defaultSeed: number, numRuns: number, env: NodeJS.ProcessEnv = process.env): { seed: number; numRuns: number } {
  return { seed: modelSeed(defaultSeed, env), numRuns };
}

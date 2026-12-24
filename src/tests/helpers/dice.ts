/** For the plays (settlement-play, company-play): the same numbers for the same seed (mulberry32), so a play can be repeated. */
export function dice(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const upTo = (most: number) => 1 + Math.floor(next() * most);
  return { next, upTo, pick: <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)] };
}

/** The plays asked for with LF_PLAY_SEED (7, or 7,8,9), else `usual`. */
export const playsOf = (usual: number[]) => (process.env.LF_PLAY_SEED ? process.env.LF_PLAY_SEED.split(',').map(Number) : usual);

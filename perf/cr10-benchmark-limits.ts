/** Fixture safety only, not a production workload policy. Larger local runs require explicit opt-in. */
export function validCr10FixtureSize(units: number, entries: number, concurrency: number, largeLocal: boolean): boolean {
  return Number.isSafeInteger(units) && units >= 1 && units <= 10000 &&
    Number.isSafeInteger(entries) && entries >= 1 && entries <= (largeLocal ? 100000 : 50000) &&
    [1, 4, 8, 10].includes(concurrency) &&
    (entries <= 50000 || (concurrency === 1 && units <= 1000));
}

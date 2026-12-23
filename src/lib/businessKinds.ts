/** Every kind of business the books are for, the main one first (older books have only the one). */
export function businessKinds(workspace: { businessType?: string; businessTypes?: readonly string[] } | null | undefined): string[] {
  const main = workspace?.businessType;
  const all = workspace?.businessTypes || [];
  // a chart applied later changes the main kind alone; the older list then no longer describes these books
  if (all.length > 0 && (!main || all.includes(main))) return [...all];
  return main ? [main] : [];
}

export function analyzeGrantMigration(snapshot: unknown, now?: Date): {
  items: { workspaceId: string; category: string }[];
  comparison: { workspaceId: string; proposed: { effectivePlan: string; billingBypassed: boolean } }[];
};

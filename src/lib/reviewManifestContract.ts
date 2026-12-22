/** Read-only view of a frozen review manifest, shared by the manifest routes and the review screen. */
export interface ManifestReceiptView {
  manifestId: string;
  groupId: string;
  workspaceId: string;
  status: 'accepted' | 'paused' | 'uncertain';
  reason: string | null;
  decidedBy: string | null;
  decidedAt: string;
  changedSinceFreeze: Array<{
    itemId: string;
    stepId: string;
    kind: 'changed' | 'removed';
    frozenVersion: string;
    liveVersion: string | null;
    command: string;
    position: number;
  }>;
  acceptedSteps: string[];
  outcomes: string[];
  delivery: string;
  note: string;
  amounts: Array<{ currency: string; acceptedCents: number; payableCents: number; paidCents: number; cashCents: number }>;
}

export interface ReviewManifestView {
  id: string;
  workspaceId: string;
  sandboxId: string;
  createdAt: string;
  expiresAt: string;
  selectionDigest: string;
  crossWorkspace: boolean;
  items: Array<{ itemId: string; stepId: string; command: string; position: number; amountCents: number; currency: string }>;
  groups: Array<{ groupId: string; workspaceId: string; stepIds: string[]; itemIds: string[]; blockedBy: string[] }>;
  receipts: ManifestReceiptView[];
  groupStates: Record<string, 'pending' | 'accepted' | 'paused' | 'uncertain'>;
}

import { collection, getDocs, query, where } from '../../../lib/db/firestore';
import { db } from '../../../firebase';
import { inlineRecordAdapter } from '../../../lib/inlineRecordAdapter';
import type { InlineRecordAdapter } from '../../../lib/inlineRecordFields';
import { assetTagProblem } from '../domain/assetTags';
import { stockWords } from '../../../locales/areas/stock-words';

interface TaggedAsset { id: string; workspaceId?: string; assetTag?: string }
type LoadTags = (workspaceId: string) => Promise<TaggedAsset[]>;

/**
 * Check all workspace tags, not the capped browser cache, before a confirmed metadata write.
 * The database also refuses a duplicate (unique index, migration 20261014010000), which catches
 * another browser writing in the gap between this read and the update.
 */
export function createAssetTagAdapter(base: InlineRecordAdapter, loadTags: LoadTags): InlineRecordAdapter {
  return {
    ...base,
    async update(target, fields, expected, workspaceId) {
      if (target.collection === 'assets' && typeof fields.assetTag === 'string' && fields.assetTag) {
        const initial = base.session();
        const session = initial ? { ...initial } : null;
        if (!session?.writable) throw new Error(stockWords.t('assetTagAdapter.yourWorkspaceRoleCannotEdit'));
        const assets = await loadTags(session.workspaceId);
        const current = base.session();
        if (!current?.writable || current.uid !== session.uid || current.workspaceId !== session.workspaceId) {
          throw new Error(stockWords.t('assetTagAdapter.workspacePermissionsChangedReopenRecord'));
        }
        const problem = assetTagProblem(fields.assetTag, assets.filter(asset => asset.workspaceId === session.workspaceId), target.id);
        if (problem) throw new Error(problem);
      }
      try {
        await base.update(target, fields, expected, workspaceId);
      } catch (err) {
        // the database's unique tag per workspace (migration 20261014010000) caught a tag saved at the same moment elsewhere
        if (/assets_workspace_tag_uq|duplicate key|23505/i.test(err instanceof Error ? err.message : String(err))) {
          throw new Error(stockWords.t('assetTagAdapter.tagAlreadyUsedAnotherAsset'), { cause: err });
        }
        throw err;
      }
    },
  };
}

export const assetTagAdapter = createAssetTagAdapter(inlineRecordAdapter, async workspaceId => {
  const snapshot = await getDocs(query(collection(db, 'assets'), where('workspaceId', '==', workspaceId)));
  return snapshot.docs.map(document => ({
    id: document.id, workspaceId: document.data().workspaceId as string,
    assetTag: typeof document.data().assetTag === 'string' ? document.data().assetTag : undefined,
  }));
});

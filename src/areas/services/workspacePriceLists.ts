import { guestSession, guestRows, writeGuestBatch, SAMPLE_WORKSPACE_ID } from '../lib/db/guestDatabase';
import { priceListsProblem, type PriceList } from '../lib/priceLists';
import { runCommand } from '../lib/runCommand';
import { tradeWords } from '../locales/areas/trade-words';

/**
 * Same list validation in the local sample; real workspaces retain their existing server route.
 * `opened`: the lists as the screen showed them, so that a list a colleague added meanwhile stays.
 */
export async function saveWorkspacePriceLists(workspaceId: string, input: unknown[], opened?: PriceList[]): Promise<PriceList[]> {
  const sampleSession = guestSession();
  if (sampleSession) {
    if (workspaceId !== SAMPLE_WORKSPACE_ID) throw new Error(tradeWords.t('workspacePriceLists.onlySampleCompanyCanBe'));
    const workspace = guestRows('workspaces').find(row => row.id === workspaceId)?.data;
    const problem = priceListsProblem(input, String(workspace?.currency || ''));
    if (problem) throw new Error(problem);
    const lists = input.map(raw => {
      const list = raw as PriceList;
      return { ...list, id: list.id || `pl_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}` };
    });
    writeGuestBatch([{ op: 'set', table: 'workspaces', id: workspaceId, merge: true, data: { priceLists: lists } }], sampleSession);
    return lists;
  }
  if (workspaceId === SAMPLE_WORKSPACE_ID) throw new Error(tradeWords.t('documentNumbers.sampleCompanyClosed'));
  const data = await runCommand<{ lists?: PriceList[] }>({
    path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/price-lists`,
    method: 'PUT',
    body: { lists: input, ...(opened ? { opened } : {}) },
  }) ?? {};
  // an answer without the saved lists means the save was not confirmed; saying so beats returning nothing
  if (!Array.isArray(data.lists)) throw new Error(tradeWords.t('workspacePriceLists.priceListsWereNotSaved'));
  return data.lists;
}

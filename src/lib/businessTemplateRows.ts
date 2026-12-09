import type { TopologyNode } from '../types';
import type { BusinessTemplate } from './businessTemplates';

// Static rows only. Columns: account code/name/type/category; node id/type/label/x/y/
// category/formula/color/valueCents; link id/source/target/weight. Empty optional node
// columns mean absent config, not an empty configured value. Canonical digests pin expansion.
const rows = (text: string) => text.split('\n').map(row => row.split('|'));
export function templateFromRows(
  id: string, name: string, description: string, accounts: string,
  topoName: string, nodes: string, links: string,
): BusinessTemplate {
  return {
    id, name, description,
    accounts: rows(accounts).map(([code, accountName, type, category]) => ({
      code, name: accountName, type: type as BusinessTemplate['accounts'][number]['type'], category,
    })),
    topology: {
      name: topoName,
      nodes: rows(nodes).map(([nodeId, type, label, x, y, category, formula, color, valueCents]) => ({
        id: nodeId, type, label, position: { x: Number(x), y: Number(y) },
        config: {
          ...(category ? { filter: { category } } : {}),
          ...(formula ? { formula } : {}),
          ...(color ? { color } : {}),
        },
        valueCents: Number(valueCents),
      }) as TopologyNode),
      links: rows(links).map(([linkId, source, target, weight]) => ({ id: linkId, source, target, weight: Number(weight) })),
    },
  };
}

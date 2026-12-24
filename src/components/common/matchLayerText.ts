import type { commonWords } from '../../locales/areas/common';

type Words = typeof commonWords.t;

const LAYERS = {
  'Empty Input': 'categoryWhyPopover.layer.empty',
  'Exact Cache Pattern Match': 'categoryWhyPopover.layer.exact',
  'Partial Cache Pattern': 'categoryWhyPopover.layer.partial',
  'Fuzzy Jaro-Winkler Metric': 'categoryWhyPopover.layer.fuzzy',
  'Bayesian Auto-Learning Model': 'categoryWhyPopover.layer.learned',
  'Fallback Manual Intervention': 'categoryWhyPopover.layer.manual',
  'Fallback Manual Intervention (Abstained: uniform prior, no discriminative evidence)': 'categoryWhyPopover.layer.noEvidence',
} as const;

const TAILS = [
  [/ \(Archived\/Inactive Account -> Fallthrough to Manual Review\)$/, 'categoryWhyPopover.layer.archived'],
  [/ \(Matched alias: (.*?)\)$/, 'categoryWhyPopover.layer.alias'],
  [/ \(Deep Labels: (.*?)\)$/, 'categoryWhyPopover.layer.labels'],
] as const;

/**
 * The matching engine's `layer` in the reader's language. The engine keeps it in English, because the bank import
 * saves it on the line and other code looks for words in it; a layer this does not know is shown as it is.
 */
export function matchLayerText(layer: string, t: Words): string {
  let rest = layer;
  const tails: string[] = [];
  for (const [pattern, id] of TAILS) {
    const found = pattern.exec(rest);
    if (!found) continue;
    rest = rest.slice(0, found.index);
    tails.unshift(t(id, { names: found[1] ?? '' }));
  }
  const named = /^(Rule|Typo Correction): (.*)$/s.exec(rest);
  const margin = /^Fallback Manual Intervention \(Abstained: margin (\S+) < 10%\)$/.exec(rest);
  const known = LAYERS[rest as keyof typeof LAYERS];
  const head = named ? t(named[1] === 'Rule' ? 'categoryWhyPopover.layer.rule' : 'categoryWhyPopover.layer.typo', { name: named[2] })
    : margin ? t('categoryWhyPopover.layer.closeCall', { margin: margin[1] })
      : known ? t(known) : rest;
  return [head, ...tails].join(' ');
}

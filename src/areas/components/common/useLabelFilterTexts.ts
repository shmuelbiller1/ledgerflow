import { useMemo } from 'react';
import type { LabelFilterTexts } from '../../lib/labelFilterRows';
import { commonWords } from '../../locales/areas/common';
import { useArea } from '../../locales/useArea';

/** The label picker's words. Apart from the report picker, so a list that filters by label does not download every report's words (D-62). */
export function useLabelFilterTexts(): LabelFilterTexts {
  const t = useArea(commonWords);
  return useMemo(() => ({
    label: t('labelFilterTexts.label'), kind: t('labelFilterTexts.kind'), value: t('labelFilterTexts.value'),
    all: t('labelFilterTexts.all'), example: t('labelFilterTexts.example'), beneath: t('labelFilterTexts.beneath'),
    add: t('labelFilterTexts.add'), remove: n => t('labelFilterTexts.remove', { n }),
  }), [t]);
}

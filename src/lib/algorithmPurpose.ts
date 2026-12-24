import type { AlgorithmDefinition } from './algorithms/types';
import { insightWords } from '../locales/areas/insight-words';
/** Presentation wording; computation and registered defaults remain unchanged. */
export function algorithmPurpose(algorithm: AlgorithmDefinition): string {
  return algorithm.id === 'planning_4'
    ? insightWords.t('algorithmPurpose.projectsCashFlowPathsUsing')
    : algorithm.description;
}

import en from '../locales/en/ui.json' with { type: 'json' };
import { uiWords } from '../locales/areas/ui';

type Row = keyof typeof en;
const word = (id: string, text: string): string => (Object.hasOwn(en, id) && en[id as Row] === text ? uiWords.t(id as Row) : text);

/** The name of a saved view as it is shown: the views the program came with are in the reader's language until renamed. */
export const viewName = (view: { id: string; name: string }): string => word(`savedView.${view.id}.name`, view.name);
export const viewAbout = (view: { id: string; description?: string }): string => word(`savedView.${view.id}.about`, view.description || '');

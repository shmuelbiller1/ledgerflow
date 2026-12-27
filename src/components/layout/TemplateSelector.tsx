import React, { useState } from 'react';
import { motion } from 'motion/react';
import { Activity, ArrowRight, Boxes, Briefcase, Check, Cloud, Factory, Globe, Hammer, Heart, Home, Layers, Network, Palette, Percent, ShoppingCart, Sparkles, Sprout, Terminal, Truck, Utensils, Wrench, X, Zap } from 'lucide-react';
import { BUSINESS_TEMPLATES } from '../../lib/businessTemplates';
import { useDialog } from '../../hooks/useDialog';
import { stateWord } from '../../lib/stateWord';
import type { CustomTemplate } from '../../types';
import AsyncButton from '../ui/AsyncButton';
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';

interface TemplateSelectorProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (id: string) => void | Promise<void>;
  onOpenAI: () => void;
  currentType: string;
  customTemplates?: CustomTemplate[];
  /** Saves the accounts of these books under a name; false when it did not work. */
  onSaveCurrent?: (name: string) => Promise<boolean>;
}

interface Choice { id: string; name: string; description?: string; accounts: Array<{ code?: string; name?: string; type?: string; category?: string }> }

const ICONS: Record<string, React.ElementType> = {
  creative: Palette, retail: ShoppingCart, saas: Cloud, realestate: Home, nonprofit: Heart, service: Briefcase, manufacturing: Factory,
  hospitality: Utensils, personal: Home, agriculture: Sprout, healthcare: Activity, logistics: Truck, subscription_box: Boxes,
  construction: Hammer, automotive: Wrench, renewable_energy: Zap, import_export: Globe, franchise: Percent, software_agency: Terminal,
  holding_company: Layers, manufacturing_multi: Factory, private_equity: Activity, enterprise_saas: Network,
};

function AccountsList({ accounts }: { accounts: Choice['accounts'] }) {
  const t = useArea(layoutWords);
  return (
    <section className="space-y-2" aria-label={t('templateSelector.accountsTemplate')}>
      <h4 className="text-xs font-semibold text-[var(--muted)]">{t('templateSelector.accountsTemplate')} ({accounts.length})</h4>
      <ul className="divide-y divide-[var(--line)] rounded-lg border border-[var(--line)] bg-[var(--surface)]">
        {accounts.map(account => (
          <li key={`${account.code ?? ''}:${account.name}`} className="flex items-center gap-3 px-3 py-2 text-xs">
            <span className="w-10 shrink-0 font-mono text-[var(--muted)]">{account.code}</span>
            <span className="min-w-0 flex-1 text-[var(--text)]" dir="auto">{account.name}</span>
            <span className="shrink-0 text-[var(--muted)]">{account.category || (account.type ? stateWord(account.type) : '')}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function TemplateSelector({ isOpen, onClose, onSelect, onOpenAI, currentType, customTemplates = [], onSaveCurrent }: TemplateSelectorProps) {
  const t = useArea(layoutWords);
  const { dialogProps, titleId } = useDialog(onClose, isOpen);
  const readyMade: Choice[] = Object.values(BUSINESS_TEMPLATES);
  const saved: Choice[] = customTemplates.map(({ id, name, description, accounts }) => ({ id, name, description, accounts: accounts ?? [] }));
  const [chosenId, setChosenId] = useState(BUSINESS_TEMPLATES[currentType] ? currentType : readyMade[0].id);
  const [name, setName] = useState('');
  if (!isOpen) return null;

  const chosen = [...saved, ...readyMade].find(choice => choice.id === chosenId) ?? readyMade[0];
  const use = async () => { await onSelect(chosen.id); };
  const useButton = (
    <AsyncButton variant="primary" role="button" onClick={use} className="btn-primary w-full">
      {t('templateSelector.useNamed', { name: chosen.name })}
    </AsyncButton>
  );
  const card = (choice: Choice, Icon: React.ElementType) => {
    const isChosen = chosen.id === choice.id;
    return (
      <li key={choice.id} className="space-y-3">
        <button type="button" aria-pressed={isChosen} onClick={() => setChosenId(choice.id)}
          className="option-state btn-tonal flex min-h-11 w-full items-start lg:h-full gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 text-start hover:border-[var(--brass-line)]">
          <Icon aria-hidden="true" size={20} className="mt-0.5 shrink-0 text-[var(--brass-text)]" />
          <span className="min-w-0 flex-1 space-y-1">
            <span className="block text-sm font-semibold text-[var(--text)]" dir="auto">{choice.name}</span>
            {choice.description && <span className="block text-xs font-normal text-[var(--muted)]" dir="auto">{choice.description}</span>}
            {currentType === choice.id && (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--pos)]"><Check aria-hidden="true" size={12} /> {t('templateSelector.use')}</span>
            )}
          </span>
        </button>
        {/* a phone has no room beside the list: the accounts and the button open under the chosen card */}
        {isChosen && <div className="space-y-3 lg:hidden">{useButton}<AccountsList accounts={choice.accounts} /></div>}
      </li>
    );
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-[100] flex items-center justify-center bg-[var(--ink)]/85 p-2 backdrop-blur-md sm:p-4">
      <motion.div initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 15 }}
        className="flex h-[92dvh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--panel)] shadow-2xl">
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[var(--line)] p-4 sm:px-6">
          <div className="space-y-1">
            <h2 id={titleId} className="text-xl font-bold text-[var(--text)]">{t('templateSelector.chooseChartAccounts')}</h2>
            <p className="max-w-2xl text-sm text-[var(--muted)]">{t('templateSelector.whatHappens')}</p>
          </div>
          <button type="button" onClick={onClose} aria-label={t('templateSelector.closeModal')} className="btn-quiet btn-icon shrink-0"><X aria-hidden="true" size={18} /></button>
        </header>

        <div className="flex min-h-0 flex-1">
          <div className="min-w-0 flex-1 space-y-8 overflow-y-auto p-4 sm:p-6">
            <button type="button" onClick={onOpenAI}
              className="btn-tonal flex min-h-11 w-full items-center gap-4 rounded-xl border border-[var(--brass-line)] bg-[var(--brass-soft)] p-4 text-start hover:border-[var(--brass)]">
              <Sparkles aria-hidden="true" size={22} className="shrink-0 text-[var(--brass-text)]" />
              <span className="min-w-0 flex-1 space-y-1">
                <span className="block text-sm font-semibold text-[var(--text)]">{t('templateSelector.aiBuiltChartAccounts')}</span>
                <span className="block text-xs text-[var(--text)]">{t('templateSelector.describeYourBusinessGetChart')}</span>
              </span>
              <ArrowRight aria-hidden="true" size={18} className="shrink-0 text-[var(--brass-text)] rtl:rotate-180" />
            </button>

            {(saved.length > 0 || onSaveCurrent) && (
              <section className="space-y-3" aria-labelledby="saved-templates">
                <h3 id="saved-templates" className="text-sm font-semibold text-[var(--text)]">{t('templateSelector.savedTemplates')}</h3>
                {saved.length > 0 && <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">{saved.map(choice => card(choice, Layers))}</ul>}
                {onSaveCurrent && (
                  <div className="flex flex-wrap items-end gap-2">
                    <label htmlFor="template-name" className="min-w-0 flex-1 space-y-1 text-xs text-[var(--muted)]">
                      <span className="block">{t('templateSelector.saveCurrentAs')}</span>
                      <input id="template-name" type="text" maxLength={120} value={name} onChange={event => setName(event.target.value)} className="input-field min-h-11 w-full" />
                    </label>
                    <AsyncButton variant="secondary" role="button" className="btn-tonal" disabled={!name.trim()} onClick={async () => { if (await onSaveCurrent(name.trim())) setName(''); }}>
                      {t('templateSelector.saveAsTemplate')}
                    </AsyncButton>
                  </div>
                )}
              </section>
            )}

            <section className="space-y-3" aria-labelledby="ready-made-templates">
              <h3 id="ready-made-templates" className="text-sm font-semibold text-[var(--text)]">{t('templateSelector.readyMadeTemplates')}</h3>
              <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">{readyMade.map(choice => card(choice, ICONS[choice.id] ?? Briefcase))}</ul>
            </section>
          </div>

          <aside className="hidden w-96 shrink-0 flex-col border-s border-[var(--line)] bg-[var(--ink)]/30 lg:flex">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-6">
              <div className="space-y-1">
                <h3 className="text-lg font-bold text-[var(--text)]" dir="auto">{chosen.name}</h3>
                {chosen.description && <p className="text-sm text-[var(--muted)]" dir="auto">{chosen.description}</p>}
              </div>
              <AccountsList accounts={chosen.accounts} />
            </div>
            <div className="shrink-0 border-t border-[var(--line)] p-4">{useButton}</div>
          </aside>
        </div>
      </motion.div>
    </div>
  );
}

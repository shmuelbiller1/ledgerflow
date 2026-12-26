import React, { useId, useState } from 'react';
import { useDialog } from '../../../hooks/useDialog';
import { uiWords } from '../../../locales/areas/ui';
import { useArea } from '../../../locales/useArea';

export interface Question {
  /** what will happen, or what is asked */
  title: string;
  /** what to type, when the title does not say it */
  label?: string;
  /** the words on the button that answers */
  button: string;
  /** the fewest letters that are an answer, and what to say about fewer; without it the box may stay empty */
  least?: { letters: number; problem: string };
}

export default function AskDialog({ title, label, button, least, onAnswer }: Question & { onAnswer: (answer: string | null) => void }) {
  const t = useArea(uiWords);
  const id = useId();
  const [text, setText] = useState('');
  const [short, setShort] = useState(false);
  const { dialogProps, titleId } = useDialog(() => onAnswer(null));
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const answer = text.trim();
    if (least && answer.length < least.letters) { setShort(true); return; }
    onAnswer(answer);
  };
  return (
    <div {...dialogProps} className="fixed inset-0 z-[700] flex items-center justify-center bg-black/50 p-4">
      <form onSubmit={submit} className="w-full max-w-md max-h-full overflow-y-auto rounded-xl bg-[var(--panel)] border border-[var(--line)] shadow-xl p-6 space-y-4">
        <h2 id={titleId} className="text-base font-semibold text-[var(--text)]">{title}</h2>
        <div>
          {label && <label htmlFor={id} className="block text-sm text-[var(--muted)] mb-1">{label}</label>}
          <textarea id={id} rows={3} value={text} onChange={event => { setText(event.target.value); setShort(false); }} aria-labelledby={label ? undefined : titleId}
            aria-invalid={short || undefined} aria-describedby={short ? `${id}-short` : undefined} maxLength={500}
            className="input-field w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]" />
          {short && <p id={`${id}-short`} role="alert" className="text-sm text-[var(--neg)] mt-1">{least?.problem}</p>}
        </div>
        <div className="flex justify-end gap-3">
          <button type="button" onClick={() => onAnswer(null)} className="btn-quiet">{t('askDialog.cancel')}</button>
          <button type="submit" className="btn-primary">{button}</button>
        </div>
      </form>
    </div>
  );
}

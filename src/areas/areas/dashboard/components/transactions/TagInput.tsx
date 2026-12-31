import React, { useState, KeyboardEvent } from 'react';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils';
import { transactionsWords } from '../../locales/areas/transactions';
import { useArea } from '../../locales/useArea';

function withOccurrenceKeys<T>(items: readonly T[], identity: (item: T) => string) {
  const occurrences = new Map<string, number>();
  return items.map(item => {
    const content = identity(item);
    const occurrence = occurrences.get(content) ?? 0;
    occurrences.set(content, occurrence + 1);
    return { item, key: JSON.stringify([content, occurrence]) };
  });
}

interface TagInputProps {
  tags: string[];
  onChange: (tags: string[]) => void;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  'aria-label'?: string;
}

export default function TagInput({ tags, onChange, disabled, placeholder = transactionsWords.t('tagInput.addTag'), className, 'aria-label': ariaLabel = transactionsWords.t('tagInput.tags') }: TagInputProps) {
  const t = useArea(transactionsWords);
  const [inputValue, setInputValue] = useState('');

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      const newTag = inputValue.trim();
      if (newTag && !tags.includes(newTag)) {
        onChange([...tags, newTag]);
      }
      setInputValue('');
    } else if (e.key === 'Backspace' && !inputValue && tags.length > 0) {
      onChange(tags.slice(0, -1));
    }
  };

  const removeTag = (indexToRemove: number) => {
    if (disabled) return;
    onChange(tags.filter((_, index) => index !== indexToRemove));
  };

  return (
    <div className={cn("flex flex-wrap items-center gap-1.5 p-1.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl focus-within:border-[var(--line)] transition-colors", className, disabled && "opacity-50 bg-[var(--ink)] cursor-not-allowed")}>
      {withOccurrenceKeys(tags, tag => tag).map(({ item: tag, key }, index) => (
        <span key={key} className="flex items-center gap-1 px-2 py-0.5 bg-[var(--surface)] text-[var(--text)] text-xs rounded-md">
          {tag}
          {!disabled && (
            <button
              aria-label={t('tagInput.removeTag', { tag })}
              type="button"
              onClick={() => removeTag(index)}
              className="text-[var(--faint)] hover:text-[var(--muted)] focus:outline-none"
            >
              <X aria-hidden="true" size={12} />
            </button>
          )}
        </span>
      ))}
      <input
        aria-label={ariaLabel}
        type="text"
        value={inputValue}
        onChange={(e) => setInputValue(e.target.value)}
        onKeyDown={handleKeyDown}
        disabled={disabled}
        placeholder={tags.length === 0 ? placeholder : ""}
        className="input-field flex-1 min-w-[60px] bg-transparent text-xs text-[var(--text)] outline-none px-1 py-0.5 placeholder:text-[var(--faint)]"
      />
    </div>
  );
}

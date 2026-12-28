import React from 'react';
import { highlightParts } from './searchHelpers';

function markedTextParts(text: string, marks: string[]) {
  let at = 0;
  return highlightParts(text, marks).map(part => {
    const key = `${at}-${part.mark ? 'mark' : 'text'}`;
    at += part.text.length;
    return part.mark
      ? <mark key={key} className="rounded bg-[var(--brass-soft)] px-0.5 font-semibold text-[var(--text)] underline decoration-[var(--brass)] decoration-2 underline-offset-2">{part.text}</mark>
      : <React.Fragment key={key}>{part.text}</React.Fragment>;
  });
}

export function MarkedText({ text, marks }: { text: string; marks: string[] }) {
  return <>{markedTextParts(text, marks)}</>;
}

import React from 'react';
import { cn } from '../../lib/utils';

/**
 * Shared native file picker. Behaviour stays the browser's (label association, accessible name,
 * accept, capture, multiple); the visible button is styled once by
 * `input[type="file"]::file-selector-button` in src/index.css, like every other upload field.
 */
export default function FileField({ className, type: _type, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input type="file" {...props} className={cn('min-h-11 w-full text-sm text-[var(--muted)]', className)} />;
}

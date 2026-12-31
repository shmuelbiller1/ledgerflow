import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '../../lib/utils';

/** The one disclosure arrow rule: closed points right (left in Hebrew), open points down. */
export function DisclosureChevron({ open, size = 14, className }: { open: boolean; size?: number; className?: string }) {
  return open
    ? <ChevronDown aria-hidden="true" size={size} className={className} />
    : <ChevronRight aria-hidden="true" size={size} className={cn('rtl:rotate-180', className)} />;
}

/**
 * The shared expandable-section treatment (docs/DESIGN_SYSTEM.md): an interactive surface with a
 * visible boundary, consistent padding and typography, hover/focus states and a directional chevron.
 * Native `<details>`/`<summary>` keeps keyboard and screen-reader behaviour.
 *
 * Uncontrolled by default. Pass `open` and `onOpenChange` to keep the open state (for example in
 * localStorage) while keeping the same markup and chevron behaviour.
 */
export default function ExpandableSection({
  title,
  children,
  defaultOpen = false,
  open,
  onOpenChange,
  onToggle,
  onInvalidCapture,
  className,
  summaryClassName,
  bodyClassName,
  summaryLabel,
  summaryTitle,
  summaryDescribedBy,
  id,
  detailsRef,
  dataTestId,
  dataAttributes,
  printHide = false,
  dir,
  lang,
}: {
  title: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean, source: 'summary' | 'native') => void;
  /** Called when a field inside a closed section fails native validation and the section must open. */
  onInvalidCapture?: React.FormEventHandler<HTMLDetailsElement>;
  /** Optional native toggle notification, for callers that keep their own open state. */
  onToggle?: (open: boolean, event: React.SyntheticEvent<HTMLDetailsElement>) => void;
  className?: string;
  summaryClassName?: string;
  bodyClassName?: string;
  /** Optional accessible name when the visible title is not plain text. */
  summaryLabel?: string;
  /** Full visible heading shown on hover when the heading wraps. */
  summaryTitle?: string;
  summaryDescribedBy?: string;
  id?: string;
  detailsRef?: React.Ref<HTMLDetailsElement>;
  dataTestId?: string;
  /** Extra data-* hooks that existing callers and tests rely on. */
  dataAttributes?: Record<string, string | undefined>;
  /** Hide the whole section when printing reports. */
  printHide?: boolean;
  dir?: string;
  lang?: string;
}) {
  const controlled = open !== undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isOpen = controlled ? open : uncontrolledOpen;
  return (
    <details
      {...dataAttributes}
      ref={detailsRef}
      id={id}
      data-testid={dataTestId}
      data-print-hide={printHide ? '' : undefined}
      dir={dir}
      lang={lang}
      className={cn('group rounded-xl border border-[var(--line)] bg-[var(--panel)]', className)}
      open={controlled ? open : uncontrolledOpen}
      onInvalidCapture={onInvalidCapture}
      onToggle={event => {
        const nextOpen = event.currentTarget.open;
        if (!controlled) setUncontrolledOpen(nextOpen);
        else if (nextOpen !== open) onOpenChange?.(nextOpen, 'native');
        onToggle?.(nextOpen, event);
      }}
    >
      <summary
        aria-label={summaryLabel}
        title={summaryTitle}
        aria-describedby={summaryDescribedBy}
        onClick={controlled ? event => { event.preventDefault(); onOpenChange?.(!open, 'summary'); } : undefined}
        className={cn('lf-expandable-summary focus-ring-inset', summaryClassName)}
      >
        {title}
        <DisclosureChevron
          open={isOpen}
          size={18}
          className="ms-auto shrink-0 text-[var(--muted)] transition-transform duration-150"
        />
      </summary>
      <div className={cn('border-t border-[var(--line)] px-4 py-3', bodyClassName)}>{children}</div>
    </details>
  );
}

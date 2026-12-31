import React, { useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '../../lib/utils';

interface AsyncButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** may resolve to a result (e.g. whether a save went through); the button only waits for it */
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => Promise<unknown> | void;
  loading?: boolean;
  loadingText?: string;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost' | 'outline';
  size?: 'sm' | 'md' | 'lg' | 'icon';
  icon?: React.ReactNode;
}

export default function AsyncButton({
  children,
  onClick,
  loading,
  loadingText,
  variant = 'primary',
  size = 'md',
  className,
  disabled,
  icon,
  ...props
}: AsyncButtonProps) {
  const [internalPending, setInternalPending] = useState(false);
  // a second click before React re-renders still sees pending = false; the ref closes that gap,
  // so a quick double click can't run the action (e.g. post a payment) twice (L-161)
  const running = useRef(false);
  const isPending = loading !== undefined ? loading : internalPending;

  const handleClick = async (e: React.MouseEvent<HTMLButtonElement>) => {
    if (isPending || disabled || running.current) return;
    
    if (onClick) {
      running.current = true;
      try {
        setInternalPending(true);
        await onClick(e);
      } finally {
        running.current = false;
        setInternalPending(false);
      }
    }
  };

  const variants = {
    // #1333 P0.5: foregrounds come from the theme's semantic pair (--on-brass on --brass), never
    // a hardcoded black/white that one theme renders unreadable (secondary hover was white on the
    // light theme's white --elevated: a nominal 1:1).
    primary: "bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] border-[var(--brass-line)] shadow-xs",
    secondary: "bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] hover:bg-[var(--elevated)]",
    danger: "bg-[color-mix(in_srgb,var(--neg)_10%,var(--surface))] text-[var(--neg)] border border-[var(--neg)]/30 hover:border-[var(--neg)]",
    ghost: "text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] border border-transparent",
    outline: "border-2 border-[var(--brass)] text-[var(--brass-text)] hover:bg-[var(--brass)] hover:text-[var(--on-brass)]"
  };

  // Sizes follow the shared control scale: 44px standard target, 8px radius, 14px text,
  // 8px icon gap. `sm` is the approved compact desktop variant; phone controls still keep 44px.
  const sizes = {
    sm: "min-h-9 px-3 py-1.5 text-[0.8125rem]",
    md: "min-h-11 px-4 py-2 text-sm",
    lg: "min-h-12 px-5 py-2.5 text-base",
    icon: "min-h-11 min-w-11 p-2"
  };

  return (
    <button
      {...props}
      onClick={handleClick}
      disabled={disabled || isPending}
      aria-busy={isPending || undefined}
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors duration-150 focus:outline-none disabled:opacity-50 disabled:cursor-not-allowed disabled:aria-busy:opacity-100 disabled:aria-busy:cursor-progress",
        variants[variant],
        sizes[size],
        className
      )}
    >
      {isPending ? (
        <Loader2 aria-hidden="true" size={size === 'sm' || size === 'icon' ? 14 : 16} className="animate-spin" />
      ) : icon ? (
        icon
      ) : null}
      
      {size !== 'icon' && (
        // callers may put an icon beside the words: it stays on the same line, with the button's own gap
        <span className="inline-flex items-center gap-[inherit]">{isPending && loadingText ? loadingText : children}</span>
      )}
    </button>
  );
}

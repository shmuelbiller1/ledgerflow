import React from 'react';
import { safeConfirm } from '../../lib/utils';
import AsyncButton from './AsyncButton';
import { uiWords } from '../../locales/areas/ui';

interface ConfirmButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  onConfirm: () => Promise<void>;
  confirmMessage?: string;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost' | 'outline';
  size?: 'sm' | 'md' | 'lg' | 'icon';
  icon?: React.ReactNode;
}

export function ConfirmButton({ onConfirm, confirmMessage = uiWords.t('confirmButton.youSure'), children, className, variant = 'danger', size, ...props }: ConfirmButtonProps) {
  const handleConfirm = async () => {
    if (safeConfirm(confirmMessage)) {
      await onConfirm();
    }
  };

  return (
    <AsyncButton onClick={handleConfirm} className={className} variant={variant} size={size} {...props}>
      {children}
    </AsyncButton>
  );
}

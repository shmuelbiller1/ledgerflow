import React from 'react';
import { GrantManagementPanel } from './GrantManagementPanel';
import { adminWords } from '../../locales/areas/admin';
import { useArea } from '../../locales/useArea';

/**
 * B6/C7 (#1335): the legacy ACC-1 "Give access" panel is retired. It no longer calls the retired
 * legacy give-access write path; it renders the one canonical access panel (grants with
 * preview/credits/expiry, audited plan override, and platform-admin role changes).
 */
export function GiveAccessPanel() {
  const t = useArea(adminWords);
  return (
    <div className="mb-6 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2">
      <p role="note" className="text-xs text-[var(--muted)]">
        {t('giveAccessPanel.legacyGiveAccessPanelRetired')}
      </p>
      <GrantManagementPanel />
    </div>
  );
}

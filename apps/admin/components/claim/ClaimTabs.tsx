'use client';

import type { ReactNode } from 'react';
import { CLAIM_TABS, type ClaimTab } from '@/lib/claim-tabs';

/** The row of tabs below the header of the claim. */
export function ClaimTabBar({
  tab,
  onSelect,
}: {
  tab: ClaimTab;
  onSelect: (tab: ClaimTab) => void;
}) {
  const move = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const at = CLAIM_TABS.findIndex((t) => t.key === tab);
    const next =
      CLAIM_TABS[(at + step + CLAIM_TABS.length) % CLAIM_TABS.length];
    onSelect(next.key);
    document.getElementById(`claim-tab-${next.key}`)?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label="Claim"
      onKeyDown={move}
      className="mb-6 flex gap-1 overflow-x-auto border-b border-gray-200"
    >
      {CLAIM_TABS.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          id={`claim-tab-${t.key}`}
          aria-selected={tab === t.key}
          aria-controls={`claim-panel-${t.key}`}
          tabIndex={tab === t.key ? 0 : -1}
          onClick={() => onSelect(t.key)}
          className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm ${
            tab === t.key
              ? 'border-gray-900 font-medium text-gray-900'
              : 'border-transparent text-gray-500 hover:text-gray-900'
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/**
 * The sections of one tab. A tab that is not open is hidden, not removed:
 * text typed on it stays, and "Save and next" still sees it.
 */
export function ClaimTabPanel({
  tab,
  open,
  children,
}: {
  tab: ClaimTab;
  /** The open tab. */
  open: ClaimTab;
  children: ReactNode;
}) {
  return (
    <div
      role="tabpanel"
      id={`claim-panel-${tab}`}
      aria-labelledby={`claim-tab-${tab}`}
      hidden={tab !== open}
      className="space-y-8"
    >
      {children}
    </div>
  );
}

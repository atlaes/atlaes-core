'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { ClosedCase } from '@/lib/admin-api';
import { closedCaseBlock, type ClaimControl } from '@/lib/closed-case-controls';
import { useCan } from '@/contexts/AuthContext';

const ClosedCaseContext = createContext<ClosedCase | null>(null);

/** Tells the locks below it whether the claim on this page is closed. */
export function ClosedCaseProvider({
  closedCase,
  children,
}: {
  closedCase: ClosedCase | null | undefined;
  children: ReactNode;
}) {
  return (
    <ClosedCaseContext.Provider value={closedCase ?? null}>
      {children}
    </ClosedCaseContext.Provider>
  );
}

/**
 * Disables the buttons and fields inside when the closed case refuses them
 * to this person; links still work. Otherwise it adds nothing.
 */
export function ClosedCaseLock({
  control,
  note = false,
  className = 'min-w-0',
  children,
}: {
  control: ClaimControl;
  /** Also write the reason above the controls. */
  note?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const closedCase = useContext(ClosedCaseContext);
  const manager = useCan()('closed_cases.manage');
  const reason = closedCaseBlock(control, closedCase, manager);
  if (!reason) return <>{children}</>;
  return (
    <fieldset
      disabled
      title={reason}
      className={`closed-case-lock ${className}`}
    >
      {note && <p className="mb-3 text-xs text-gray-500">{reason}</p>}
      {children}
    </fieldset>
  );
}

'use client';

import { useState } from 'react';
import { apiErrorMessage } from '@/lib/account-api';
import type { PayoutDecision } from '@/lib/payout-api';
import { formatShortDate } from '../format';
import { DEADLINE_COPY as T } from './copy';
import { openDecision } from './open-decision';

/**
 * Heading and, when the date has passed, the advice for the formal
 * objection deadline. Only a date the law firm verified is shown;
 * otherwise the client is sent to the decision itself.
 */
export function deadlineText(decision: PayoutDecision): {
  heading: string;
  passed: string | null;
} | null {
  const deadline = decision.formalDeadline;
  if (!deadline) return null;
  const date = deadline.date ? formatShortDate(deadline.date) : null;
  return {
    heading: date ? T.verified(date) : T.unverified,
    passed: deadline.status === 'passed' && date ? T.passed(date) : null,
  };
}

/** Deadline notice of screen 1a, always visible before submission. */
export function FormalDeadline({ decision }: { decision: PayoutDecision }) {
  const [error, setError] = useState<string | null>(null);
  const t = deadlineText(decision);
  if (!t) return null;
  const open = () => {
    setError(null);
    openDecision(decision.id).catch((e) =>
      setError(apiErrorMessage(e, T.openFailed))
    );
  };
  return (
    <div className="pay-warn" role="note">
      <div>
        <p className="pay-warn-title">{t.heading}</p>
        {t.passed ? <p className="pay-warn-text">{t.passed}</p> : null}
        <p className="pay-warn-text">{T.report}</p>
        {decision.hasDocument ? (
          <button type="button" className="pay-link" onClick={open}>
            {T.open}
          </button>
        ) : null}
        {error ? (
          <p className="pay-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}

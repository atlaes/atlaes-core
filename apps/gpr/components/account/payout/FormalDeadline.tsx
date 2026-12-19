'use client';

import { useState } from 'react';
import { apiErrorMessage } from '@/lib/account-api';
import payoutApi, { type PayoutDecision } from '@/lib/payout-api';
import { formatLongDate } from '../format';
import { DEADLINE_COPY as T } from './copy';

/**
 * Formal objection deadline, kept apart from the review date we ask for.
 * Only a date the law firm verified is shown; otherwise the client is
 * sent to the decision itself. `report` adds the notice of screen 1a.
 */
export function FormalDeadline({
  decision,
  report = false,
}: {
  decision: PayoutDecision;
  report?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const deadline = decision.formalDeadline;
  if (!deadline) return null;
  const date = deadline.date ? formatLongDate(deadline.date) : null;
  const open = async () => {
    setError(null);
    // Opened before the request so the browser does not block the tab.
    const tab = window.open('', '_blank');
    try {
      const url = await payoutApi.decisionDocumentUrl(decision.id);
      if (!url) throw new Error(T.openFailed);
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      } else window.location.href = url;
    } catch (e) {
      tab?.close();
      setError(apiErrorMessage(e, T.openFailed));
    }
  };
  return (
    <div className="pay-warn" role="note">
      <div>
        <p className="pay-warn-title">
          {date ? T.verified(date) : T.unverified}
        </p>
        {deadline.status === 'passed' && date ? (
          <p className="pay-warn-text">{T.passed(date)}</p>
        ) : null}
        {report ? <p className="pay-warn-text">{T.report}</p> : null}
        {decision.hasDocument ? (
          <button type="button" className="pay-add" onClick={() => void open()}>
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

'use client';

import type { PayoutCaseChoice } from '@/lib/payout-api';
import { caseHref, caseTitle } from '../home-state';
import { LinkButton } from '../primitives';
import { CASES_COPY } from './copy';

/** An account with more than one refund: the client opens one of them. */
export function CaseChoice({ cases }: { cases: PayoutCaseChoice[] }) {
  return (
    <>
      {cases.map((c) => (
        <div className="acc-banner" key={c.claimId}>
          <div className="acc-banner-text">
            <p className="acc-banner-body">{caseTitle(c)}</p>
          </div>
          <LinkButton href={caseHref(c.claimId)} size="sm">
            {CASES_COPY.open}
          </LinkButton>
        </div>
      ))}
    </>
  );
}

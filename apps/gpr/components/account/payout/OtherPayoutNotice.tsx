'use client';

import { caseHref } from '../home-state';
import { buttonClass } from '../primitives';
import { CASES_COPY, OTHER_PAYOUT_COPY } from './copy';
import { openOtherPayout } from './other-payout';
import { usePayoutStateQuery } from './usePayout';

/**
 * Another payout of the account is open too. Reads what the screen loaded;
 * a full page load, so every screen then works on that claim.
 */
export function OtherPayoutNotice() {
  const other = openOtherPayout(usePayoutStateQuery(false).data);
  if (!other) return null;
  return (
    <div className="acc-banner" role="status">
      <div className="acc-banner-text">
        <p className="acc-banner-body">{OTHER_PAYOUT_COPY[other.service]}</p>
      </div>
      <a
        href={caseHref(other.claimId)}
        className={buttonClass('secondary', 'sm')}
      >
        {CASES_COPY.open}
      </a>
    </div>
  );
}

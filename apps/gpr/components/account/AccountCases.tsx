'use client';

import type { AccountCase } from '@/lib/account-api';
import { withClaim } from '@/lib/payout-claim';
import { accountCaseTitle } from './home-state';
import { buttonClass } from './primitives';
import { CASES_COPY } from './payout/copy';

/**
 * The other cases of the account, each with its own state. A full page load:
 * every screen then works on the case of the link.
 */
export function OtherCases({
  data,
}: {
  data: Pick<AccountCase, 'cases' | 'caseId' | 'companyPayout'>;
}) {
  return (
    <>
      {data.companyPayout ? (
        <div className="acc-banner">
          <div className="acc-banner-text">
            <p className="acc-banner-body">{CASES_COPY.companyPension}</p>
          </div>
          <a
            href={withClaim('/account/payout', data.companyPayout)}
            className={buttonClass('secondary', 'sm')}
          >
            {CASES_COPY.open}
          </a>
        </div>
      ) : null}
      {data.cases
        .filter((c) => c.claimId !== data.caseId)
        .map((c) => (
          <div className="acc-banner" key={c.claimId}>
            <div className="acc-banner-text">
              <p className="acc-banner-body">{accountCaseTitle(c)}</p>
            </div>
            <a
              href={withClaim('/account', c.claimId)}
              className={buttonClass('secondary', 'sm')}
            >
              {CASES_COPY.open}
            </a>
          </div>
        ))}
    </>
  );
}

/** Whose case the page shows; nothing for an ordinary account. */
export function ShownCase({
  data,
}: {
  data: Pick<AccountCase, 'cases' | 'caseId'>;
}) {
  const shown = data.cases.find((c) => c.claimId === data.caseId);
  return shown ? (
    <p className="acc-eyebrow">{CASES_COPY.refundOf(shown.name)}</p>
  ) : null;
}

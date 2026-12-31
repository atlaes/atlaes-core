/**
 * The opt-out link every optional e-mail carries. Same page and same kind of
 * signature as the review link, for the person instead of a claim.
 */
import { siteBase } from '../payout-emails/signers';
import { idOfToken, signedToken } from '../payout-emails/review-opt-out-link';

const PURPOSE = 'optional-emails-opt-out-v1';
/** Tells the page which of the two opt-outs the link is about. */
const PREFIX = 'o.';

export const optionalOptOutToken = (userId: string): string =>
  PREFIX + signedToken(PURPOSE, userId);

/** Null: a link of the review e-mail, or none of ours. */
export const userOfOptionalToken = (token: string): string | null =>
  token.startsWith(PREFIX)
    ? idOfToken(PURPOSE, token.slice(PREFIX.length))
    : null;

export const optionalOptOutUrl = (userId: string): string =>
  `${siteBase()}/no-review-requests#${optionalOptOutToken(userId)}`;

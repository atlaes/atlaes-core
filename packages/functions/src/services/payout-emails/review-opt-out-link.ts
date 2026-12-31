/**
 * The "Don't ask me for a review" link of the review invitation. Signed for
 * this one purpose: it is no session, opens nothing and shows nothing. The
 * page behind it asks for a click, because mail scanners open links.
 */
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { getJwtSecret } from '../../utils/env';
import { siteBase } from './signers';

const PURPOSE = 'review-opt-out-v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const sign = (claimId: string): Buffer =>
  createHmac(
    'sha256',
    Buffer.from(
      hkdfSync(
        'sha256',
        Buffer.from(getJwtSecret()),
        Buffer.from('atlaes'),
        Buffer.from(PURPOSE),
        32
      )
    )
  )
    .update(claimId)
    .digest();

export const reviewOptOutToken = (claimId: string): string =>
  `${claimId}.${sign(claimId).toString('base64url')}`;

/** The claim the link was made for; null for anything we did not sign. */
export function claimOfOptOutToken(token: string): string | null {
  const [claimId, signature, ...rest] = token.split('.');
  if (rest.length || !signature || !UUID.test(claimId)) return null;
  const given = Buffer.from(signature, 'base64url');
  const expected = sign(claimId);
  return given.length === expected.length && timingSafeEqual(given, expected)
    ? claimId
    : null;
}

/** After the "#", so that the token reaches no server log or statistics. */
export const reviewOptOutUrl = (claimId: string): string =>
  `${siteBase()}/no-review-requests#${reviewOptOutToken(claimId)}`;

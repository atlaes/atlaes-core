/**
 * Is the stored pack still right? The one question every exit asks: the law
 * firm's download, its file link and its posting, staff's download and
 * dispatch on the direct route, and the screens that offer them. A pack is
 * out of date when the claim's details changed since it was built, a
 * signature is missing, or a document was signed again.
 *
 * A pack built before this check existed names no content: for it only the
 * signatures are compared.
 *
 * What was posted or sent stays as it was. Nobody writes to the law firm;
 * staff get a task (identity-signature-task.ts).
 */

import { createHash } from 'crypto';
import { eq } from 'drizzle-orm';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import { db } from '../../utils/db';
import { openCorrectionHold } from '../correction-hold-state';
import { signaturesMissing } from '../identity-correction-state';
import { detailsOf } from './rules';
import { contentOf, versionsOf } from './store';

type ClaimRow = typeof claimsTable.$inferSelect;

export const PACK_OUT_OF_DATE =
  'this pack is out of date: the client’s details changed and ATLAES is replacing it. Please do not send it. If it was already sent, tell ATLAES the date.';

/** Printed by a pack, but on no page that the client signs. */
const PACK_ONLY = ['passportIssueDate', 'passportExpiryDate', 'phone'] as const;

/**
 * Names what the pack prints of the claim, field by field, kept in its
 * manifest. By field, so that one added here later does not make every
 * pack built before look out of date.
 */
export async function packContent(
  claim: ClaimRow
): Promise<Record<string, string>> {
  const values = {
    ...detailsOf(
      claim.handlingRoute === 'direct' ? 'direct_forms' : 'a1310',
      await contentOf(claim)
    ),
    ...Object.fromEntries(PACK_ONLY.map((f) => [f, claim[f] ?? null])),
    v0901Answers: claim.v0901Answers ?? null,
  };
  return Object.fromEntries(
    Object.entries(values).map(([field, value]) => [
      field,
      createHash('sha256')
        .update(
          `${field}:${typeof value === 'object' ? JSON.stringify(value) : String(value).trim()}`
        )
        .digest('hex')
        .slice(0, 16),
    ])
  );
}

export const sameAsBuilt = async (
  built: Record<string, string> | undefined,
  claim: ClaimRow
): Promise<boolean> => {
  const now = await packContent(claim);
  return Object.entries(built ?? {}).every(
    ([field, key]) => !(field in now) || now[field] === key
  );
};

/** Posted or sent: recorded, or the firm said so. */
export const isPosted = async (
  claim: Pick<ClaimRow, 'id' | 'lawFirmSubmittedAt' | 'submissionDispatchedAt'>,
  exec: any = db
): Promise<boolean> =>
  !!(claim.lawFirmSubmittedAt || claim.submissionDispatchedAt) ||
  (await openCorrectionHold(claim.id, exec))?.firmAnswer === 'posted';

export async function packOutOfDate(
  claimId: string,
  exec: any = db
): Promise<boolean> {
  const [claim]: ClaimRow[] = await exec
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (!claim || resolveCaseType(claim) !== 'drv_refund') return false;
  if (await isPosted(claim, exec)) return false;
  const m = claim.submissionPackManifest as {
    content?: Record<string, string>;
    signed?: boolean;
  } | null;
  // A direct pack can be built with empty signature lines, for reading.
  const unsigned = claim.handlingRoute === 'direct' && m?.signed === false;
  if (!unsigned && (await signaturesMissing(claimId, exec))) return true;
  const builtAt = claim.submissionPackGeneratedAt;
  if (!claim.submissionPackS3Key || !builtAt) return false;
  if (!(await sameAsBuilt(m?.content, claim))) return true;
  return (await versionsOf(claimId, exec)).some(
    (v) =>
      v.state === 'authorised' &&
      (v.source === 'online' || v.source === 'paper') &&
      v.authorisedAt! > builtAt
  );
}

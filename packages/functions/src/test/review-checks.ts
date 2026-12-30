import { eq } from 'drizzle-orm';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import { reviewChecks } from '../drizzle/schema/review-checks';
import { documents } from '../drizzle/schema/shared';
import { CERTIFIED_ON } from '../services/claim-check-rules';
import { answerCheck, checksOf } from '../services/claim-checks';
import { ClaimReviewService } from '../services/claim-review';
import { releaseByPerson } from '../services/firm-release';
import { testDb as db } from './helpers';

/** Puts a file on the claim, as if uploaded `at`. */
export async function addClaimFile(
  claimId: string,
  role: string,
  at = new Date()
): Promise<string> {
  const [claim] = await db
    .select({ userId: claimsTable.userId })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  const [doc] = await db
    .insert(documents)
    .values({
      userId: claim.userId,
      fileName: `${role}.pdf`,
      fileType: 'application/pdf',
      fileSize: 10,
      s3Key: `claims/${claimId}/${role}-${at.getTime()}.pdf`,
      documentType: role,
      status: 'completed',
      createdAt: at,
    })
    .returning();
  await db
    .insert(claimDocuments)
    .values({ claimId, documentId: doc.id, documentRole: role, createdAt: at });
  return doc.id;
}

export async function checksFor(claimId: string) {
  const [row] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  return checksOf(row);
}

/** The certification date staff read on the A1002, whatever day it is. */
export async function dateA1002(claimId: string, at: Date): Promise<void> {
  await db.insert(reviewChecks).values({
    claimId,
    item: CERTIFIED_ON,
    answer: 'ok',
    certifiedOn: at.toISOString().slice(0, 10),
    documentVersion: (await checksFor(claimId)).a1002.version,
    answeredAt: new Date(),
  });
}

/**
 * Staff answer every point of the GPR checklist with "in order". Adds a
 * certified A1002 when the claim has none, and today as the certification
 * date when nobody recorded one.
 */
export async function passChecks(
  claimId: string,
  staffId: string
): Promise<void> {
  if (!(await checksFor(claimId)).a1002.version)
    await addClaimFile(claimId, 'certified_id_form');
  for (const s of (await checksFor(claimId)).states)
    if (s.answer !== 'ok')
      await answerCheck(claimId, staffId, {
        item: s.key,
        answer: 'ok',
        seen: s.version,
      });
  if (!(await checksFor(claimId)).a1002.certifiedOn)
    await dateA1002(claimId, new Date());
}

/** Every tick of a claim of another service. */
export const allTicks = (keys: string[]) =>
  Object.fromEntries(keys.map((k) => [k, true]));

/** The whole way of a GPR claim to the firm: check, approve, release. */
export async function checkApproveRelease(
  claimId: string,
  staffId: string,
  asOf?: Date
) {
  await passChecks(claimId, staffId);
  await ClaimReviewService.approve(claimId, staffId);
  return releaseByPerson(claimId, staffId, asOf);
}

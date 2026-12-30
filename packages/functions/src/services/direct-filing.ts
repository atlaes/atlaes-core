/**
 * Filing a German pension refund directly, without the law firm, is not
 * part of the launch (handover v1.2 ch. 03). The code for it stays; this
 * switch keeps staff from starting it. Claims that are on the direct route
 * already are finished there or go to the law firm.
 *
 * Refunds of the KVBW, VddB and VddKO and all CompanyPension claims are not
 * affected.
 */

import { eq } from 'drizzle-orm';
import { db } from '../utils/db';
import {
  claimsTable,
  defaultHandlingRoute,
  resolveCaseType,
  type ClaimHandlingRoute,
} from '../drizzle/schema/claims';

export const GPR_DIRECT_FILING_OFFERED = false;

/** Why this route cannot be chosen, or null. */
export async function directFilingRefusal(
  claimId: string,
  route: ClaimHandlingRoute
): Promise<string | null> {
  if (GPR_DIRECT_FILING_OFFERED || route !== 'direct') return null;
  const [claim] = await db
    .select({
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
      handlingRoute: claimsTable.handlingRoute,
    })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!claim || resolveCaseType(claim) !== 'drv_refund') return null;
  const current = claim.handlingRoute ?? defaultHandlingRoute('drv_refund');
  return current === 'direct'
    ? null
    : 'A German pension refund is filed through the law firm. Direct filing is not offered.';
}

/**
 * Draft applications when a credit is matched (handover v1.2 ch. 07: "check
 * for other products, drafts, closed or already paid claims"). A draft is no
 * mandate, so no credit is ever booked on one or suggested for it. But it
 * may be the person the bank means: while a draft has the name or the VSNR
 * of the text, a person decides. Only the firm's Aktenzeichen with the full
 * name still books by itself, because a draft has none.
 */
import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import { nameFit, type GprMatch } from './gpr-match';
import { compact } from './match';

export interface DraftPerson {
  claimId: string;
  firstName: string | null;
  lastName: string | null;
  vsnr: string | null;
}

/** GPR drafts of everybody: most have no law firm yet. */
export async function draftPeople(): Promise<DraftPerson[]> {
  const rows: (DraftPerson & {
    caseType: string | null;
    pensionType: string | null;
    applicationId: string | null;
  })[] = await db
    .select({
      claimId: claimsTable.id,
      firstName: claimsTable.firstName,
      lastName: claimsTable.lastName,
      vsnr: claimsTable.vsnr,
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
    })
    .from(claimsTable)
    .where(eq(claimsTable.status, 'draft'));
  return rows.filter((c) => resolveCaseType(c) === 'drv_refund');
}

/** The match as it is, or for a person because of a draft. Pure. */
export function unlessDraft(
  match: GprMatch,
  line: { reference: string; payer: string },
  drafts: DraftPerson[]
): GprMatch {
  // No evidence: another service, with its own rules.
  if (!match.claimId || !match.evidence) return match;
  if (match.reason !== 'vsnr+name' && match.reason !== 'name+amount')
    return match;
  const letters = compact(`${line.reference} ${line.payer}`);
  const meant = drafts.filter((d) => {
    const own = d.vsnr ? compact(d.vsnr) : '';
    return (
      (own.length >= 10 && letters.includes(own)) ||
      nameFit(line.reference, d, true) !== 'none'
    );
  });
  if (!meant.length) return match;
  const refs = meant.slice(0, 3).map((d) => d.claimId.slice(0, 8));
  return {
    claimId: null,
    reason: 'ambiguous',
    suggestions: [match.claimId],
    evidence: {
      ...match.evidence,
      reason: 'ambiguous',
      why: `An application that was not submitted yet fits this name or VSNR too (${refs.join(', ')}${meant.length > 3 ? ` and ${meant.length - 3} more` : ''}). Check who the payment is for.`,
    },
  };
}

import { and, desc, eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { claimsTable } from '../drizzle/schema/claims';
import { leads } from '../drizzle/schema/leads';
import {
  GPR_ELIG_SIGNUP_TYPE,
  eligibilityAnswersSchema,
  eligibilityEstimateSchema,
} from './leads/gpr-eligibility';
import { countryIso } from './law-firm-pack';

/**
 * Suggestions for the claim form from the eligibility check the client signed
 * up with (task 173), so that they do not type the same answers twice.
 *
 * Only suggestions: nothing here is written to the claim. The form shows them
 * in fields that are still empty and saves them when the client continues, so
 * the claim never holds an answer from a link that the client has not seen.
 */
export interface ClaimPrefill {
  /** English country name, as the passport step shows it. */
  nationality?: string;
  /** ISO alpha-2, as the address step stores it. */
  currentCountry?: string;
  germanContributionMonths?: number;
}

/** English name of a country code, or null for a code that is no country. */
function countryNameEn(code: string): string | null {
  const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(code);
  return name && name !== code && code !== 'ZZ' ? name : null;
}

/** The name, if `countryIso` leads it back to the code: the pack reads it. */
function nationalityName(code: string): string | null {
  const name = countryNameEn(code);
  return name && countryIso(name) === code ? name : null;
}

/** Pure: the stored answers of a sign-up → suggestions for the claim. */
export function prefillFromAnswers(stored: unknown): ClaimPrefill {
  const parsed = eligibilityAnswersSchema.safeParse(stored);
  if (!parsed.success) return {};
  const a = parsed.data;
  const out: ClaimPrefill = {};
  // With two citizenships the passport decides which one is meant.
  const nationality = a.secondCitizenship
    ? null
    : nationalityName(a.citizenship);
  if (nationality) out.nationality = nationality;
  if (countryNameEn(a.residence)) out.currentCountry = a.residence;
  const estimate = eligibilityEstimateSchema.safeParse(
    (stored as { estimate?: unknown }).estimate
  );
  const months = estimate.success ? estimate.data.months : a.contributionMonths;
  if (months && months <= 600) out.germanContributionMonths = months;
  return out;
}

/**
 * Suggestions for one of the client's own claims; null when it is not theirs.
 * Empty unless it is a draft refund of their own contributions: a surviving
 * spouse may have answered the check for the late spouse.
 */
export async function claimPrefill(
  claimId: string,
  userId: string
): Promise<ClaimPrefill | null> {
  const [claim] = await db
    .select({
      status: claimsTable.status,
      caseType: claimsTable.caseType,
      claimType: claimsTable.claimType,
    })
    .from(claimsTable)
    .where(and(eq(claimsTable.id, claimId), eq(claimsTable.userId, userId)))
    .limit(1);
  if (!claim) return null;
  if (
    claim.status !== 'draft' ||
    claim.caseType !== 'drv_refund' ||
    claim.claimType !== 'own_refund'
  )
    return {};
  // `user_id` is set at sign-in, once the e-mail address is proven.
  const [signup] = await db
    .select({ answers: leads.answers })
    .from(leads)
    .where(and(eq(leads.type, GPR_ELIG_SIGNUP_TYPE), eq(leads.userId, userId)))
    .orderBy(desc(leads.createdAt))
    .limit(1);
  return signup ? prefillFromAnswers(signup.answers) : {};
}

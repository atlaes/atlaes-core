/**
 * Loads the contacts behind the lead figures (lead-rules.ts): three queries,
 * however many people there are.
 *
 * Left out: anonymous checks (never stored), requests for a guide alone,
 * reminders of the VBL service, test traffic, staff accounts and the cases
 * staff open for a payout of an old mandate. Nothing in the platform marks
 * an enquiry as spam, so spam that left an address is still counted. An
 * account without a GPR claim or enquiry names no service and is not a lead.
 */

import { and, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { isE2eTestAddress } from '../../utils/e2e';
import { claimsTable } from '../../drizzle/schema/claims';
import { leads } from '../../drizzle/schema/leads';
import { partnerIntroductions, users } from '../../drizzle/schema/shared';
import {
  isTestTouch,
  touchesOf,
  type AttributionTouch,
} from '../partner-attribution';
import { GPR_ELIG_LEAD_TYPES } from '../leads/gpr-eligibility';
import { SURVIVOR_CLAIM_TYPE } from '../survivor-claim';
import {
  eligibilityOf,
  leadsOf,
  type Contact,
  type Lead,
  type LeadVia,
  type SourceFacts,
} from './lead-rules';
import { berlinLocal } from './periods';

const VIA: Record<string, LeadVia> = {
  'claim-lead': 'enquiry',
  [GPR_ELIG_LEAD_TYPES.review]: 'review',
  [GPR_ELIG_LEAD_TYPES.reminder]: 'reminder',
  [GPR_ELIG_LEAD_TYPES.signup]: 'signup',
};
/** The guide sheet of the old site is no lead by itself. */
const GUIDE_IMPORT = 'legacy_guide';

const fullName = (first: string | null, last: string | null) =>
  [first, last].filter(Boolean).join(' ').trim() || null;

/** A staff correction of the account's partner, also to "no partner". */
function correctionOf(u: {
  partner: string | null;
  placement: string | null;
  attribution: unknown;
}): Contact['corrected'] {
  const staff = (u.attribution as { staff?: unknown } | null)?.staff;
  return Array.isArray(staff) && staff.length
    ? { partner: u.partner, placement: u.placement }
    : null;
}

const account = {
  id: users.id,
  email: users.email,
  role: users.role,
  partner: users.partner,
  placement: users.placement,
  attribution: users.attribution,
};

export async function loadContacts(): Promise<Contact[]> {
  const [enquiries, claims, introductions] = await Promise.all([
    db
      .select({
        id: leads.id,
        type: leads.type,
        email: leads.email,
        userId: leads.userId,
        firstName: leads.firstName,
        lastName: leads.lastName,
        partner: leads.partner,
        placement: leads.placement,
        via: leads.via,
        referrer: leads.referrer,
        utmSource: leads.utmSource,
        utmMedium: leads.utmMedium,
        utmCampaign: leads.utmCampaign,
        utmTerm: leads.utmTerm,
        gclid: leads.gclid,
        fbclid: leads.fbclid,
        result: leads.result,
        verdict: leads.verdict,
        fileFrom: leads.fileFrom,
        canApplyFrom: leads.canApplyFrom,
        origin: leads.source,
        submittedAt: leads.submittedAt,
        createdAt: leads.createdAt,
        account,
      })
      .from(leads)
      .leftJoin(
        users,
        or(
          eq(users.id, leads.userId),
          and(
            sql`${leads.userId} is null`,
            sql`lower(${users.email}) = lower(${leads.email})`
          )
        )
      )
      .where(inArray(leads.type, Object.keys(VIA))),
    db
      .select({
        id: claimsTable.id,
        claimType: claimsTable.claimType,
        firstName: claimsTable.firstName,
        lastName: claimsTable.lastName,
        partner: claimsTable.partner,
        placement: claimsTable.placement,
        attribution: claimsTable.attribution,
        createdAt: claimsTable.createdAt,
        account,
      })
      .from(claimsTable)
      .innerJoin(users, eq(users.id, claimsTable.userId))
      .where(
        and(
          eq(claimsTable.caseType, 'drv_refund'),
          eq(claimsTable.payoutOnly, false)
        )
      ),
    db
      .select({
        id: partnerIntroductions.id,
        email: partnerIntroductions.email,
        userId: partnerIntroductions.userId,
        partner: partnerIntroductions.partner,
        placement: partnerIntroductions.placement,
        attribution: partnerIntroductions.attribution,
        at: partnerIntroductions.introducedAt,
      })
      .from(partnerIntroductions)
      .where(ne(partnerIntroductions.channel, GUIDE_IMPORT)),
  ]);

  const out: Contact[] = [];
  const staff = new Set<string>();
  const isStaff = (a: { id: string | null; role: string | null } | null) => {
    if (!a?.id || (a.role ?? 'user') === 'user') return false;
    staff.add(a.id);
    return true;
  };

  for (const l of enquiries) {
    if (isE2eTestAddress(l.email) || isTestTouch(l) || isStaff(l.account))
      continue;
    const at =
      l.origin === 'sheet-import' && l.submittedAt
        ? l.submittedAt
        : l.createdAt;
    out.push({
      id: l.id,
      at: berlinLocal(at),
      via: VIA[l.type],
      email: l.email,
      accountEmail: l.account?.email ?? null,
      userId: l.userId ?? l.account?.id ?? null,
      name: fullName(l.firstName, l.lastName),
      source: l,
      eligibility: eligibilityOf(l),
      corrected: l.account && correctionOf(l.account),
    });
  }
  for (const c of claims) {
    const [first] = touchesOf(c.attribution) as [
      (AttributionTouch & SourceFacts)?,
    ];
    if (
      !c.createdAt ||
      isE2eTestAddress(c.account.email) ||
      (first && isTestTouch(first)) ||
      isStaff(c.account)
    )
      continue;
    out.push({
      id: c.id,
      at: berlinLocal(c.createdAt),
      via: 'signup',
      email: c.account.email,
      userId: c.account.id,
      name: fullName(c.firstName, c.lastName),
      source: { ...first, partner: c.partner, placement: c.placement },
      eligibility: 'undetermined',
      claim: { id: c.id, survivor: c.claimType === SURVIVOR_CLAIM_TYPE },
      corrected: correctionOf(c.account),
    });
  }
  for (const i of introductions) {
    const touch = (i.attribution as { touch?: AttributionTouch } | null)?.touch;
    if (
      isE2eTestAddress(i.email) ||
      (touch && isTestTouch(touch)) ||
      (i.userId && staff.has(i.userId))
    )
      continue;
    out.push({
      id: i.id,
      at: berlinLocal(i.at),
      via: 'introduction',
      email: i.email,
      userId: i.userId,
      name: null,
      source: { ...touch, partner: i.partner, placement: i.placement },
      eligibility: 'undetermined',
    });
  }
  return out;
}

export const loadLeads = async (): Promise<Lead[]> =>
  leadsOf(await loadContacts());

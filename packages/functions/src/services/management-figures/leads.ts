/**
 * Loads the contacts behind the lead figures (lead-rules.ts): five queries,
 * however many people there are. Accounts are matched here, by id and by
 * every address they have or had, and not by the database, which would
 * compare each enquiry with each account.
 *
 * Left out: anonymous checks (never stored), requests for a guide alone,
 * reminders of the VBL service, test traffic, staff accounts and the cases
 * staff open for a payout of an old mandate. Nothing in the platform marks
 * an enquiry as spam, so spam that left an address is still counted. An
 * account without a GPR claim or enquiry names no service and is not a lead.
 */

import { and, eq, inArray, ne, sql } from 'drizzle-orm';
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

interface FormerAddress {
  userId: string;
  email: string;
}
const plain = (email: string) => email.trim().toLowerCase();

/** What staff replaced in a client's details; as in services/orders.ts. */
async function formerAddresses(): Promise<FormerAddress[]> {
  const rows = await db.execute(sql`
    select distinct c.user_id as "userId",
      lower(h.metadata->'before'->>'email') as email
    from claims.claim_workflow_states h
    join claims.claims c on c.id = h.claim_id
    where h.metadata->>'action' = 'client_details_update'
      and h.metadata->'before'->>'email' is not null
      and c.user_id is not null`);
  return rows as unknown as FormerAddress[];
}

interface Named {
  userId: string | null;
  email: string | null;
}

/**
 * The account of a contact: the one it names, else the one with its address
 * today, else the one that had it before. An address two accounts had
 * before tells neither.
 */
export function accountFinder<T extends { id: string; email: string }>(
  accounts: T[],
  former: FormerAddress[]
) {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const byEmail = new Map(accounts.map((a) => [plain(a.email), a]));
  const before = new Map<string, T | null>();
  for (const f of former) {
    const a = byId.get(f.userId);
    const email = plain(f.email);
    if (!a) continue;
    const other = before.get(email);
    before.set(email, other === undefined || other === a ? a : null);
  }
  /** undefined: nobody; null: more than one account, so it tells neither. */
  const holder = (email: string) =>
    byEmail.get(plain(email)) ?? before.get(plain(email));
  const accountOf = (c: Named): T | null =>
    c.userId
      ? (byId.get(c.userId) ?? null)
      : (c.email && holder(c.email)) || null;
  /**
   * The address to know the contact by. One that names its account but
   * carries an address that is not, or not only, that account's own must not
   * tie the two people together.
   */
  const addressOf = (c: Named): string | null => {
    const own = c.userId ? byId.get(c.userId) : undefined;
    const other = c.email ? holder(c.email) : undefined;
    return own && other !== undefined && other !== own ? own.email : c.email;
  };
  return { accountOf, addressOf };
}

/** An enquiry has no columns for these; its first visit keeps them. */
function paidClicks(attribution: unknown): SourceFacts {
  const [first] = touchesOf(attribution) as SourceFacts[];
  return {
    gbraid: first?.gbraid,
    wbraid: first?.wbraid,
    msclkid: first?.msclkid,
  };
}

export async function loadContacts(): Promise<Contact[]> {
  const [accounts, former, enquiries, claims, introductions] =
    await Promise.all([
      db.select(account).from(users),
      formerAddresses(),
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
          attribution: leads.attribution,
          result: leads.result,
          verdict: leads.verdict,
          fileFrom: leads.fileFrom,
          canApplyFrom: leads.canApplyFrom,
          origin: leads.source,
          submittedAt: leads.submittedAt,
          createdAt: leads.createdAt,
        })
        .from(leads)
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

  const { accountOf, addressOf } = accountFinder(accounts, former);
  const out: Contact[] = [];
  const isStaff = (a: { role: string | null } | null) =>
    (a?.role ?? 'user') !== 'user';

  for (const l of enquiries) {
    const known = accountOf(l);
    if (
      isE2eTestAddress(l.email) ||
      isE2eTestAddress(known?.email) ||
      isTestTouch(l) ||
      isStaff(known)
    )
      continue;
    const at =
      l.origin === 'sheet-import' && l.submittedAt
        ? l.submittedAt
        : l.createdAt;
    out.push({
      id: l.id,
      at: berlinLocal(at),
      via: VIA[l.type],
      email: addressOf(l),
      accountEmail: known?.email ?? null,
      userId: l.userId ?? known?.id ?? null,
      name: fullName(l.firstName, l.lastName),
      source: { ...l, ...paidClicks(l.attribution) },
      eligibility: eligibilityOf(l),
      corrected: known && correctionOf(known),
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
    const known = accountOf(i);
    if (
      isE2eTestAddress(i.email) ||
      isE2eTestAddress(known?.email) ||
      (touch && isTestTouch(touch)) ||
      isStaff(known)
    )
      continue;
    out.push({
      id: i.id,
      at: berlinLocal(i.at),
      via: 'introduction',
      email: addressOf(i),
      userId: i.userId ?? known?.id ?? null,
      name: null,
      source: { ...touch, partner: i.partner, placement: i.placement },
      eligibility: 'undetermined',
    });
  }
  return out;
}

export const loadLeads = async (): Promise<Lead[]> =>
  leadsOf(await loadContacts());

/**
 * Pension office times and complaints for managers (launch handover ch. 12,
 * row 12-6). Read only. Definitions: ./measures.ts; who had a claim when:
 * ./timeline.ts and ./history.ts.
 *
 * A fixed number of queries, whatever the number of claims. GPR claims with
 * a posting date only; payout customers, whose application was not ours, and
 * the accounts of the automatic tests are left out.
 */

import { asc, sql, type SQL } from 'drizzle-orm';
import { db } from '../../utils/db';
import { pensionOffices } from '../../drizzle/schema/office-calls';
import { reportedOffices } from '../client-updates/office-reports';
import type { IsoDate } from '../client-updates/schedule';
import { officeKey } from '../office-calls/offices';
import { todayBerlin } from '../payout-flow/deadlines';
import { historyExists } from './history';
import {
  COMPARABLE_FROM,
  GAPS,
  LISTS,
  NO_OFFICE,
  entriesOf,
  measure,
  rowOf,
  type ClaimFacts,
  type Complaint,
  type Decision,
  type Entry,
  type Gap,
  type Measure,
  type Measured,
  type OfficeRow,
} from './measures';
import { testClaimIds } from '../test-claims';
import type { OfficeChange } from './timeline';

/** First and last month of posting, "YYYY-MM"; null: no limit. */
export interface Period {
  from: string | null;
  to: string | null;
}

export interface OfficeTimes {
  observedAt: string;
  today: IsoDate;
  period: Period;
  comparableFrom: number;
  overall: OfficeRow;
  /** By name; the claims without a recorded office last. */
  offices: OfficeRow[];
  /** All offices together, by the month of posting, newest first. */
  months: { month: string; row: OfficeRow }[];
  gaps: { gap: Gap; count: number }[];
}

export interface ListRequest {
  measure: Measure | 'gaps';
  /** A name of LISTS, or a Gap. */
  list: string;
  /** Null: all offices together. */
  office: string | null;
  page: number;
  limit: number;
}

export interface ListRow extends Entry {
  /** What the records of the claim leave open. */
  gaps: Gap[];
}

export interface ListPage {
  observedAt: string;
  rows: ListRow[];
  total: number;
  page: number;
  limit: number;
}

type Row = Record<string, any>;
const run = async (query: SQL): Promise<Row[]> =>
  (await db.execute(query)) as unknown as Row[];

/** GPR as resolveCaseType; the posting as services/filings. */
const cohort = (period: Period, test: string) => sql`
  select * from (
    select c.id, c.first_name, c.last_name, c.status, c.pension_office,
      c.drv_office, c.decision_received_at is not null as decision_noted,
      c.funds_received_at is not null as funds_received,
      exists (select 1 from claims.contract_withdrawals w
        where w.claim_id = c.id and (w.not_effective_at is null
          or c.submission_hold = 'withdrawal_received')) as withdrawn,
      coalesce(
        (select f.filed_on from claims.claim_filings f
          where f.claim_id = c.id and f.number = 1 and exists (
            select 1 from claims.claim_filings l
            where l.claim_id = c.id and l.number > 1)),
        c.submission_date,
        (coalesce(c.law_firm_submitted_at, c.submission_dispatched_at)
          at time zone 'Europe/Berlin')::date
      ) as filed_on
    from claims.claims c
    where (c.case_type = 'drv_refund' or (c.case_type is null
        and c.pension_type is distinct from 'private'
        and c.application_id is not null))
      and not c.payout_only
      and c.id <> all(string_to_array(${test}, ',')::uuid[])
  ) posted
  where filed_on is not null
    and (${period.from}::text is null
      or filed_on >= (${period.from}::text || '-01')::date)
    and (${period.to}::text is null
      or filed_on < (${period.to}::text || '-01')::date + interval '1 month')`;

async function load(period: Period): Promise<ClaimFacts[]> {
  // The same accounts as in every part of the management page.
  const posted = cohort(period, [...(await testClaimIds())].join(','));
  const inCohort = (column: SQL) =>
    sql`${column} in (select id from (${posted}) cohort)`;
  const [claims, filings, changes, decisions, complaints] = await Promise.all([
    run(
      sql`select id, first_name, last_name, status, pension_office,
        drv_office, decision_noted, funds_received, withdrawn,
        filed_on::text as posted_on
        from (${posted}) cohort order by filed_on, id`
    ),
    run(sql`select claim_id, filed_on::text as filed_on, answered_rejections
      from claims.claim_filings where number > 1
      and ${inCohort(sql`claim_id`)} order by claim_id, number`),
    historyExists().then((ready) =>
      ready
        ? run(sql`select claim_id, kind, office, previous_office,
            effective_on::text as effective_on
            from claims.claim_office_changes
            where ${inCohort(sql`claim_id`)}
            order by claim_id, recorded_at, id`)
        : []
    ),
    run(sql`select claim_id, null::uuid as rejection_id,
        decision_date::text as decided_on, office,
        published_at is not null as confirmed
      from claims.payout_decisions
      where source <> 'upload_rejected' and ${inCohort(sql`claim_id`)}
      union all
      select claim_id, id, decision_date::text, null, state = 'recorded'
      from claims.drv_rejections
      where state <> 'dismissed' and ${inCohort(sql`claim_id`)}`),
    // Entries from before complaints had a proof (0134) stay valid. A call
    // sends nothing, and an uncertain entry confirms nothing.
    run(sql`select claim_id, sent_on::text as sent_on, office
      from claims.office_complaints
      where status = 'sent' and sent_on is not null
        and ${inCohort(sql`claim_id`)}
      union all
      select l.claim_id, l.contact_date::text, null
      from claims.client_contact_log l
      where l.type = 'complaint' and l.channel <> 'phone' and not l.uncertain
        and ${inCohort(sql`l.claim_id`)}
        and not exists (select 1 from claims.office_complaints o
          where o.contact_id = l.id)`),
  ]);
  const reported = await reportedOffices(
    claims.map((c) => ({
      id: c.id,
      pensionOffice: c.pension_office || c.drv_office || null,
    }))
  );
  const by = (rows: Row[]) => {
    const map = new Map<string, Row[]>();
    for (const r of rows)
      map.set(r.claim_id, [...(map.get(r.claim_id) ?? []), r]);
    return (id: string) => map.get(id) ?? [];
  };
  const [filingsOf, changesOf, decisionsOf, complaintsOf] = [
    filings,
    changes,
    decisions,
    complaints,
  ].map(by);
  return claims.map((c): ClaimFacts => {
    const later = filingsOf(c.id);
    const answered = new Set<string>(
      later.flatMap((f) => f.answered_rejections ?? [])
    );
    const found = decisionsOf(c.id);
    return {
      claimId: c.id,
      claimant:
        [c.first_name, c.last_name].filter(Boolean).join(' ') || 'No name',
      filings: [c.posted_on, ...later.map((f) => f.filed_on)],
      office: c.pension_office || c.drv_office || null,
      changes: changesOf(c.id).map(
        (h): OfficeChange => ({
          kind: h.kind,
          office: h.office,
          previousOffice: h.previous_office,
          effectiveOn: h.effective_on,
        })
      ),
      decisions: found
        .filter((d) => d.confirmed)
        .map(
          (d): Decision => ({
            date: d.decided_on,
            office: d.office,
            answered: !!d.rejection_id && answered.has(d.rejection_id),
          })
        ),
      unconfirmedDecision: found.some((d) => !d.confirmed),
      decisionNoted: c.decision_noted,
      fundsReceived: c.funds_received,
      ended:
        c.withdrawn ||
        ['rejected', 'completed', 'withdrawn'].includes(c.status),
      complaints: complaintsOf(c.id).map(
        (x): Complaint => ({ sentOn: x.sent_on, office: x.office })
      ),
      moveReported: reported.has(c.id),
    };
  });
}

/** Offices of the measured claims, named as in the directory. */
async function officeNames(
  claims: Measured[]
): Promise<{ key: string; name: string | null }[]> {
  const names = new Map<string, string | null>();
  for (const m of claims)
    for (const e of [...m.offices, ...m.complaints])
      if (!names.has(e.office)) names.set(e.office, e.officeName);
  const directory: { name: string }[] = await db
    .select({ name: pensionOffices.name })
    .from(pensionOffices)
    .orderBy(asc(pensionOffices.name));
  for (const { name } of directory) {
    const key = officeKey(name);
    if (names.has(key)) names.set(key, name);
  }
  return [...names]
    .map(([key, name]) => ({ key, name: key === NO_OFFICE ? null : name }))
    .sort((a, b) =>
      a.name === null
        ? 1
        : b.name === null
          ? -1
          : a.name.localeCompare(b.name, 'de')
    );
}

/** The list exists for this measure. */
export const knownList = (measure: ListRequest['measure'], list: string) =>
  measure === 'gaps'
    ? (GAPS as readonly string[]).includes(list)
    : Object.hasOwn(LISTS, list);

export class OfficeTimesService {
  static async overview(
    period: Period,
    now = new Date()
  ): Promise<OfficeTimes> {
    const today = todayBerlin(now);
    const claims = (await load(period)).map((c) => measure(c, today));
    const offices = await officeNames(claims);
    const months = [...new Set(claims.map((m) => m.filedOn.slice(0, 7)))]
      .sort()
      .reverse();
    return {
      observedAt: now.toISOString(),
      today,
      period,
      comparableFrom: COMPARABLE_FROM,
      overall: rowOf(claims, null, today),
      offices: offices.map((o) => rowOf(claims, o, today)),
      months: months.map((month) => ({
        month,
        row: rowOf(
          claims.filter((m) => m.filedOn.startsWith(month)),
          null,
          today
        ),
      })),
      gaps: GAPS.map((gap) => ({
        gap,
        count: claims.filter((m) => m.gaps.includes(gap)).length,
      })).filter((g) => g.count > 0),
    };
  }

  /** The claims behind one figure, the longest running first. */
  static async list(
    period: Period,
    request: ListRequest,
    now = new Date()
  ): Promise<ListPage> {
    const today = todayBerlin(now);
    const claims = (await load(period)).map((c) => measure(c, today));
    const gapsOf = new Map(claims.map((m) => [m.claimId, m.gaps]));
    const entries =
      request.measure === 'gaps'
        ? claims
            .filter((m) => m.gaps.includes(request.list as Gap))
            .map((m) => m.handling)
        : entriesOf(claims, request.measure, request.office).filter((e) =>
            LISTS[request.list](e, today)
          );
    entries.sort(
      (a, b) =>
        a.startedOn.localeCompare(b.startedOn) ||
        a.claimId.localeCompare(b.claimId)
    );
    const names = new Map(
      (await officeNames(claims)).map((o) => [o.key, o.name])
    );
    const start = (request.page - 1) * request.limit;
    return {
      observedAt: now.toISOString(),
      rows: entries.slice(start, start + request.limit).map((e) => ({
        ...e,
        officeName: names.get(e.office) ?? null,
        gaps: gapsOf.get(e.claimId) ?? [],
      })),
      total: entries.length,
      page: request.page,
      limit: request.limit,
    };
  }
}

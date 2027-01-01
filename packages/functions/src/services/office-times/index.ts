/**
 * Pension office times and complaints for managers (launch handover ch. 12,
 * row 12-6). Read only. Definitions: ./measures.ts; who had a claim when:
 * ./timeline.ts and ./history.ts.
 *
 * A fixed number of queries, whatever the number of claims. The claims and
 * their decisions are those of DRV performance (services/management).
 */

import { asc, sql, type SQL } from 'drizzle-orm';
import { db } from '../../utils/db';
import { pensionOffices } from '../../drizzle/schema/office-calls';
import { reportedOffices } from '../client-updates/office-reports';
import type { IsoDate } from '../client-updates/schedule';
import { drvFacts } from '../management';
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

/** Posted claims are the ones under DRV performance, first posting included. */
async function load(period: Period, today: IsoDate): Promise<ClaimFacts[]> {
  const facts = (await drvFacts()).filter(({ postedOn }) => {
    const month = postedOn.slice(0, 7);
    return (
      postedOn <= today &&
      (!period.from || month >= period.from) &&
      (!period.to || month <= period.to)
    );
  });
  const ids = facts.map((f) => f.claimId).join(',');
  const inCohort = (column: SQL) =>
    sql`${column} = any(string_to_array(${ids}, ',')::uuid[])`;
  const [rows, filings, changes, unconfirmed, complaints] = await Promise.all([
    run(
      sql`select id, first_name, last_name, pension_office, drv_office
        from claims.claims where ${inCohort(sql`id`)}`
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
    run(sql`select claim_id from claims.payout_decisions
      where published_at is null and source <> 'upload_rejected'
        and ${inCohort(sql`claim_id`)}
      union
      select claim_id from claims.drv_rejections
      where state not in ('recorded', 'dismissed')
        and ${inCohort(sql`claim_id`)}`),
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
  const claimOf = new Map(rows.map((r) => [r.id as string, r]));
  const open = new Set(unconfirmed.map((r) => r.claim_id as string));
  const reported = await reportedOffices(
    rows.map((c) => ({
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
  const [filingsOf, changesOf, complaintsOf] = [
    filings,
    changes,
    complaints,
  ].map(by);
  return facts.flatMap((f): ClaimFacts[] => {
    const c = claimOf.get(f.claimId);
    if (!c) return [];
    const later = filingsOf(c.id);
    const answered = new Set<string>(
      later.flatMap((l) => l.answered_rejections ?? [])
    );
    return [
      {
        claimId: c.id,
        claimant:
          [c.first_name, c.last_name].filter(Boolean).join(' ') || 'No name',
        filings: [f.postedOn, ...later.map((l) => l.filed_on)],
        office: c.pension_office || c.drv_office || null,
        changes: changesOf(c.id).map(
          (h): OfficeChange => ({
            kind: h.kind,
            office: h.office,
            previousOffice: h.previous_office,
            effectiveOn: h.effective_on,
          })
        ),
        decisions: f.letters.map(
          (l): Decision => ({
            date: l.date,
            receivedOn: l.receivedOn,
            office: l.office,
            answered: !!l.rejectionId && answered.has(l.rejectionId),
          })
        ),
        unconfirmedDecision: open.has(c.id),
        notedOn: f.notedOn,
        settled: f.settled,
        ended: f.ended,
        complaints: complaintsOf(c.id).map(
          (x): Complaint => ({ sentOn: x.sent_on, office: x.office })
        ),
        moveReported: reported.has(c.id),
      },
    ];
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
    const claims = (await load(period, today)).map((c) => measure(c, today));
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
    const claims = (await load(period, today)).map((c) => measure(c, today));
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

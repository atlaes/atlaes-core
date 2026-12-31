/**
 * Where GPR work with the law firm stands (handover v1.2 ch. 12): handed
 * over, posted, waiting, and how long ago the firm last uploaded DRV
 * letters and account statements. Managers see it on Home → Management;
 * nothing here sends an e-mail or opens a task, and the firm is never
 * contacted from it.
 *
 * Every number is the length of a list of this file, so a counter always
 * opens exactly the records it counts. Days are calendar days in Berlin and
 * a threshold counts from its day on: released on a Monday with 7 days is
 * late on the next Monday. Claims of the automatic tests, and letters on
 * them, are left out (services/test-claims.ts).
 */

import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { db } from '../utils/db';
import { claimFilings } from '../drizzle/schema/claim-filings';
import { claimRefilings } from '../drizzle/schema/claim-refilings';
import {
  claimCorrespondence,
  claimsTable,
  effectiveHandlingRouteSql,
  resolveCaseType,
} from '../drizzle/schema/claims';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { statementImports } from '../drizzle/schema/payout-queue';
import { documents, users } from '../drizzle/schema/shared';
import { endedState, type EndedState } from './claim-ended';
import { claimCase } from './client-updates/case-columns';
import { diffDays, type IsoDate } from './client-updates/schedule';
import { postedOf } from './document-signing/pack-current';
import { LawFirmService } from './law-firm';
import { OpsSettingsService } from './ops-settings';
import { firmOriginals } from './paper-originals/state';
import { todayBerlin } from './payout-flow/deadlines';
import { refilingBlockedBy } from './refilings/blocked';
import { testClaimIds } from './test-claims';
import { logger, toErrorMeta } from '../utils/logger';
import { whenTableExists } from '../utils/missing-table';

export const MONITOR_LISTS = [
  'released',
  'submitted',
  'awaiting',
  'overdue',
  'originals',
  'letters',
  'statements',
] as const;
export type MonitorList = (typeof MONITOR_LISTS)[number];

export interface MonitorCase {
  claimId: string;
  claimant: string;
  lawFirmRef: string | null;
  releasedOn: IsoDate;
  downloadedOn: IsoDate | null;
  postedOn: IsoDate | null;
  /** Posted, also when nobody recorded the day. */
  posted: boolean;
  /** Calendar days since the release. */
  days: number;
  onHold: boolean;
  ended: EndedState | null;
  /** Not ready to post: the client's paper originals are outstanding. */
  waitsForOriginals: boolean;
  /**
   * Not posted and at or past the threshold. Not while originals are
   * outstanding; with them the days count from the day they were here.
   */
  overdue: boolean;
  /** Filed again after a rejection (services/refilings). */
  secondApplication: boolean;
}

/** One successful upload of the firm. */
export interface MonitorUpload {
  id: string;
  fileName: string;
  uploadedAt: string;
  uploadedOn: IsoDate;
  uploadedBy: string | null;
  /** Letters: the case it is filed to. */
  claimId: string | null;
  /** Statements: bookings in the file, and its latest booking date. */
  lines: number | null;
  coveredThrough: IsoDate | null;
}

export interface UploadAge {
  lastOn: IsoDate | null;
  days: number | null;
  late: boolean;
}

const ageOf = (
  last: IsoDate | null,
  today: IsoDate,
  threshold: number
): UploadAge => {
  const days = last ? diffDays(last, today) : null;
  return { lastOn: last, days, late: days !== null && days >= threshold };
};

/** The records of a counter. Pure. */
export function casesOf(
  cases: MonitorCase[],
  list: Exclude<MonitorList, 'letters' | 'statements'>,
  today: IsoDate,
  /** YYYY-MM, for `released` and `submitted`; the others are as of today. */
  month: string = today.slice(0, 7)
): MonitorCase[] {
  if (list === 'released' || list === 'submitted') {
    // The same applications in both: those handed over in the month.
    return cases.filter(
      (c) => c.releasedOn.startsWith(month) && (list === 'released' || c.posted)
    );
  }
  return cases.filter(
    (c) =>
      !c.posted &&
      !c.ended &&
      (list === 'originals') === c.waitsForOriginals &&
      (list !== 'overdue' || c.overdue)
  );
}

/** Why the law firm is on the intervention list of the managers. */
export type FirmReason = 'firm_posting' | 'firm_letters' | 'firm_statements';

/** One line of that list. It is no task: nobody owns it or closes it. */
export interface FirmException {
  reason: FirmReason;
  /** The records it opens. */
  list: MonitorList;
  /** firm_posting: applications at or past the limit. */
  count: number | null;
  /** The uploads: calendar days since the last one. */
  days: number | null;
}

/** The figures that are past their limit, at most one line each. Pure. */
export function firmExceptions(o: {
  counts: { overdue: number };
  letters: UploadAge;
  statements: UploadAge;
}): FirmException[] {
  const lines: [boolean, FirmException][] = [
    [
      o.counts.overdue > 0,
      {
        reason: 'firm_posting',
        list: 'overdue',
        count: o.counts.overdue,
        days: null,
      },
    ],
    [
      o.letters.late,
      {
        reason: 'firm_letters',
        list: 'letters',
        count: null,
        days: o.letters.days,
      },
    ],
    [
      o.statements.late,
      {
        reason: 'firm_statements',
        list: 'statements',
        count: null,
        days: o.statements.days,
      },
    ],
  ];
  return lines.filter(([on]) => on).map(([, line]) => line);
}

const dayOf = (d: Date | null): IsoDate | null => (d ? todayBerlin(d) : null);

export class LawFirmMonitorService {
  /**
   * `anyRecord`: posted is what the rest of the platform takes for posted
   * (document-signing/pack-current.ts), a date recorded by staff included;
   * otherwise only what the firm reported in its portal.
   */
  private static async cases(
    firmId: string,
    today: IsoDate,
    postingDays: number,
    anyRecord: boolean
  ): Promise<MonitorCase[]> {
    const rows = await db
      .select({
        id: claimsTable.id,
        firstName: claimsTable.firstName,
        lastName: claimsTable.lastName,
        caseType: claimsTable.caseType,
        pensionType: claimsTable.pensionType,
        applicationId: claimsTable.applicationId,
        lawFirmRef: claimsTable.lawFirmRef,
        releasedAt: claimsTable.lawFirmReleasedAt,
        downloadedAt: claimsTable.lawFirmDownloadedAt,
        lawFirmSubmittedAt: claimsTable.lawFirmSubmittedAt,
        submissionDispatchedAt: claimsTable.submissionDispatchedAt,
        // The same table through the client-updates view of it.
        staffDate: claimCase.submissionDate,
        hold: claimsTable.submissionHold,
        stoppedAt: claimsTable.lawFirmStoppedAt,
        ended: sql<EndedState | null>`${endedState}`,
      })
      .from(claimsTable)
      .where(
        and(
          eq(claimsTable.lawFirmId, firmId),
          isNotNull(claimsTable.lawFirmReleasedAt),
          sql`${effectiveHandlingRouteSql()} = 'law_firm'`,
          sql`${claimsTable.status} not in ('draft', 'deleted')`
        )
      )
      .orderBy(claimsTable.lawFirmReleasedAt);
    const refunds = rows.filter(
      (r: (typeof rows)[number]) => resolveCaseType(r) === 'drv_refund'
    );
    const posted = anyRecord
      ? await postedOf(refunds)
      : new Set(
          refunds
            .filter((r: (typeof rows)[number]) => r.lawFirmSubmittedAt)
            .map((r: (typeof rows)[number]) => r.id)
        );
    const originals = await firmOriginals(
      refunds
        .filter((r: (typeof rows)[number]) => !posted.has(r.id) && !r.ended)
        .map((r: (typeof rows)[number]) => r.id)
    );
    return refunds.map((r: (typeof rows)[number]): MonitorCase => {
      const releasedOn = dayOf(r.releasedAt)!;
      const days = diffDays(releasedOn, today);
      const papers = originals.get(r.id);
      const waitsForOriginals = !!papers && papers.state !== 'received';
      const readyDays = papers?.receivedOn
        ? Math.min(days, diffDays(papers.receivedOn, today))
        : days;
      return {
        claimId: r.id,
        claimant:
          [r.firstName, r.lastName].filter(Boolean).join(' ') || 'Unnamed',
        lawFirmRef: r.lawFirmRef,
        releasedOn,
        downloadedOn: dayOf(r.downloadedAt),
        postedOn: posted.has(r.id)
          ? (dayOf(r.lawFirmSubmittedAt ?? r.submissionDispatchedAt) ??
            r.staffDate)
          : null,
        posted: posted.has(r.id),
        days,
        // Also stopped after the download (firm-stop.ts).
        onHold: !!r.hold || (!!r.stoppedAt && !posted.has(r.id)),
        ended: r.ended ?? null,
        waitsForOriginals,
        overdue:
          !posted.has(r.id) &&
          !r.ended &&
          !waitsForOriginals &&
          readyDays >= postingDays,
        secondApplication: false,
      };
    });
  }

  /** Second applications released to the firm, each with its own dates. */
  private static async secondApplications(
    firmId: string,
    today: IsoDate,
    postingDays: number
  ): Promise<MonitorCase[]> {
    const rows = await whenTableExists(
      () =>
        db
          .select({
            id: claimsTable.id,
            firstName: claimsTable.firstName,
            lastName: claimsTable.lastName,
            lawFirmRef: claimsTable.lawFirmRef,
            releasedAt: claimRefilings.releasedAt,
            downloadedAt: claimRefilings.downloadedAt,
            postedOn: claimFilings.filedOn,
            ended: sql<EndedState | null>`${endedState}`,
          })
          .from(claimRefilings)
          .innerJoin(claimsTable, eq(claimsTable.id, claimRefilings.claimId))
          .leftJoin(claimFilings, eq(claimFilings.id, claimRefilings.filingId))
          .where(
            and(
              eq(claimsTable.lawFirmId, firmId),
              inArray(claimRefilings.state, ['released', 'filed']),
              isNotNull(claimRefilings.releasedAt),
              sql`${effectiveHandlingRouteSql()} = 'law_firm'`,
              sql`${claimsTable.status} not in ('draft', 'deleted')`
            )
          ),
      []
    );
    return Promise.all(
      rows.map(async (r: any): Promise<MonitorCase> => {
        const releasedOn = dayOf(r.releasedAt)!;
        const days = diffDays(releasedOn, today);
        return {
          claimId: r.id,
          claimant:
            [r.firstName, r.lastName].filter(Boolean).join(' ') || 'Unnamed',
          lawFirmRef: r.lawFirmRef,
          releasedOn,
          downloadedOn: dayOf(r.downloadedAt),
          postedOn: r.postedOn,
          posted: !!r.postedOn,
          days,
          onHold: !r.postedOn && (await refilingBlockedBy(r.id)).length > 0,
          ended: r.ended ?? null,
          // A claim that needs originals gets no full second application.
          waitsForOriginals: false,
          overdue: !r.postedOn && !r.ended && days >= postingDays,
          secondApplication: true,
        };
      })
    );
  }

  /** Both, longest waiting first. */
  private static async applications(
    firmId: string,
    today: IsoDate,
    postingDays: number,
    anyRecord: boolean
  ): Promise<MonitorCase[]> {
    const [test, first, second] = await Promise.all([
      testClaimIds(),
      this.cases(firmId, today, postingDays, anyRecord),
      this.secondApplications(firmId, today, postingDays),
    ]);
    const all = second.length
      ? [...first, ...second].sort((a, b) =>
          a.releasedOn.localeCompare(b.releasedOn)
        )
      : first;
    return all.filter((c) => !test.has(c.claimId));
  }

  /**
   * Letters the firm sent, decisions included, newest first: through the
   * return channel, or on the page of a GPR case. Not what ATLAES uploaded itself, nor a file that turned
   * out to be no case letter. A file sent twice is stored once.
   */
  private static async letters(firmId: string): Promise<MonitorUpload[]> {
    const test = [...(await testClaimIds())];
    const [channel, onCase] = await Promise.all([
      this.channelLetters(firmId, test),
      this.caseLetters(firmId, test),
    ]);
    return [...channel, ...onCase]
      .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))
      .slice(0, 100);
  }

  /**
   * Uploads on the case page. The return channel files its letters to the
   * case too, under its own source: those are not counted again.
   */
  private static async caseLetters(
    firmId: string,
    test: string[]
  ): Promise<MonitorUpload[]> {
    const rows = await db
      .select({
        id: claimCorrespondence.id,
        fileName: documents.fileName,
        createdAt: claimCorrespondence.createdAt,
        email: users.email,
        claimId: claimCorrespondence.claimId,
      })
      .from(claimCorrespondence)
      .innerJoin(claimsTable, eq(claimsTable.id, claimCorrespondence.claimId))
      .innerJoin(documents, eq(documents.id, claimCorrespondence.documentId))
      .leftJoin(users, eq(users.id, claimCorrespondence.uploadedBy))
      .where(
        and(
          eq(claimCorrespondence.lawFirmId, firmId),
          test.length
            ? notInArray(claimCorrespondence.claimId, test)
            : undefined,
          eq(claimCorrespondence.direction, 'provider_in'),
          eq(claimCorrespondence.source, 'portal_upload'),
          sql`${users.role} is distinct from 'admin'`,
          // As resolveCaseType: old rows have no case type of their own.
          sql`(${claimsTable.caseType} = 'drv_refund' or (${claimsTable.caseType} is null and ${claimsTable.pensionType} is distinct from 'private' and ${claimsTable.applicationId} is not null))`
        )
      )
      .orderBy(desc(claimCorrespondence.createdAt))
      .limit(100);
    return rows.map((r: (typeof rows)[number]) => ({
      id: r.id,
      fileName: r.fileName,
      uploadedAt: r.createdAt!.toISOString(),
      uploadedOn: todayBerlin(r.createdAt!),
      uploadedBy: r.email,
      claimId: r.claimId,
      lines: null,
      coveredThrough: null,
    }));
  }

  private static async channelLetters(
    firmId: string,
    test: string[]
  ): Promise<MonitorUpload[]> {
    const rows = await db
      .select({
        id: lawFirmLetters.id,
        fileName: lawFirmLetters.fileName,
        createdAt: lawFirmLetters.createdAt,
        email: users.email,
        claimId: lawFirmLetters.claimId,
      })
      .from(lawFirmLetters)
      .leftJoin(users, eq(users.id, lawFirmLetters.uploadedBy))
      .where(
        and(
          eq(lawFirmLetters.lawFirmId, firmId),
          test.length
            ? or(
                isNull(lawFirmLetters.claimId),
                notInArray(lawFirmLetters.claimId, test)
              )
            : undefined,
          // Its uploads on a case are in the correspondence already.
          eq(lawFirmLetters.channel, 'firm_bulk'),
          sql`${lawFirmLetters.status} <> 'dismissed'`,
          sql`${users.role} is distinct from 'admin'`
        )
      )
      .orderBy(desc(lawFirmLetters.createdAt))
      .limit(100);
    return rows.map((r: (typeof rows)[number]) => ({
      id: r.id,
      fileName: r.fileName,
      uploadedAt: r.createdAt.toISOString(),
      uploadedOn: todayBerlin(r.createdAt),
      uploadedBy: r.email,
      claimId: r.claimId,
      lines: null,
      coveredThrough: null,
    }));
  }

  /**
   * Account statements (Kontoeingänge) of the firm, newest first. A file
   * with no booking that was not on an earlier one is a repeated upload and
   * does not count. The booking dates say how far the account is covered;
   * a date after the upload is a mistake in the file.
   */
  private static async statements(firmId: string): Promise<MonitorUpload[]> {
    const covered = sql<
      string | null
    >`(select max(l.value_date)::text from claims.statement_lines l where l.import_id = ${statementImports.id} and l.status <> 'invalid' and l.value_date <= (${statementImports.createdAt} at time zone 'Europe/Berlin')::date)`;
    const rows = await db
      .select({
        id: statementImports.id,
        fileName: statementImports.fileName,
        createdAt: statementImports.createdAt,
        email: users.email,
        lines: statementImports.lineCount,
        covered: sql<string | null>`${covered}`,
      })
      .from(statementImports)
      .leftJoin(users, eq(users.id, statementImports.uploadedBy))
      .where(
        and(
          eq(statementImports.lawFirmId, firmId),
          sql`${users.role} is distinct from 'admin'`,
          sql`exists (select 1 from claims.statement_lines l where l.import_id = ${statementImports.id} and l.status <> 'invalid' and not exists (select 1 from claims.statement_lines e join claims.statement_imports i on i.id = e.import_id where e.law_firm_id = l.law_firm_id and e.dedupe_hash = l.dedupe_hash and e.import_id <> l.import_id and i.created_at < ${statementImports.createdAt}))`
        )
      )
      .orderBy(desc(statementImports.createdAt))
      .limit(100);
    return rows.map((r: (typeof rows)[number]) => ({
      id: r.id,
      fileName: r.fileName,
      uploadedAt: r.createdAt!.toISOString(),
      uploadedOn: todayBerlin(r.createdAt!),
      uploadedBy: r.email,
      claimId: null,
      lines: r.lines,
      coveredThrough: r.covered,
    }));
  }

  /** The figures; null without an active law firm. */
  static async overview(
    now: Date = new Date(),
    month?: string,
    anyRecord = false
  ) {
    const firm = await LawFirmService.getDefaultFirm();
    if (!firm) return null;
    const today = todayBerlin(now);
    const thresholds = await OpsSettingsService.lawFirmMonitor();
    const [cases, letters, statements] = await Promise.all([
      this.applications(firm.id, today, thresholds.postingDays, anyRecord),
      this.letters(firm.id),
      this.statements(firm.id),
    ]);
    const count = (list: Parameters<typeof casesOf>[1]) =>
      casesOf(cases, list, today, month).length;
    return {
      firm: { id: firm.id, name: firm.name },
      today,
      thresholds,
      counts: {
        released: count('released'),
        submitted: count('submitted'),
        awaiting: count('awaiting'),
        overdue: count('overdue'),
        originals: count('originals'),
      },
      letters: ageOf(
        letters[0]?.uploadedOn ?? null,
        today,
        thresholds.lettersDays
      ),
      statements: {
        ...ageOf(
          statements[0]?.uploadedOn ?? null,
          today,
          thresholds.statementsDays
        ),
        // The latest booking on any of them, whenever it was uploaded.
        coveredThrough: statements.reduce<IsoDate | null>(
          (max, s) =>
            s.coveredThrough && (!max || s.coveredThrough > max)
              ? s.coveredThrough
              : max,
          null
        ),
      },
    };
  }

  /**
   * The lines for the intervention list. `failed`: they could not be read;
   * the tasks of the list are shown all the same.
   */
  static async exceptions(now: Date = new Date()): Promise<{
    firm: string | null;
    postingDays: number | null;
    failed: boolean;
    lines: FirmException[];
  }> {
    try {
      const o = await this.overview(now);
      return {
        firm: o?.firm.name ?? null,
        postingDays: o?.thresholds.postingDays ?? null,
        failed: false,
        lines: o ? firmExceptions(o) : [],
      };
    } catch (error) {
      logger.error('Law firm exceptions failed', toErrorMeta(error));
      return { firm: null, postingDays: null, failed: true, lines: [] };
    }
  }

  /** The records behind one figure. */
  static async records(
    list: MonitorList,
    now: Date = new Date(),
    month?: string,
    anyRecord = false
  ) {
    const firm = await LawFirmService.getDefaultFirm();
    const today = todayBerlin(now);
    const thresholds = await OpsSettingsService.lawFirmMonitor();
    const base = { firm: firm?.name ?? null, today, thresholds };
    if (!firm) return { ...base, cases: [], uploads: [] };
    if (list === 'letters')
      return { ...base, cases: [], uploads: await this.letters(firm.id) };
    if (list === 'statements')
      return { ...base, cases: [], uploads: await this.statements(firm.id) };
    const cases = await this.applications(
      firm.id,
      today,
      thresholds.postingDays,
      anyRecord
    );
    return { ...base, cases: casesOf(cases, list, today, month), uploads: [] };
  }
}

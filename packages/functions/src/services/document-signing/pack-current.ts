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
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import { claimFilings } from '../../drizzle/schema/claim-filings';
import { claimRefilings } from '../../drizzle/schema/claim-refilings';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import { correctionHolds } from '../../drizzle/schema/correction-holds';
import { drvRejections } from '../../drizzle/schema/drv-rejections';
import { auditLogs } from '../../drizzle/schema/shared';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import { claimCase } from '../client-updates/case-columns';
import { heldAsPosted } from '../correction-hold-state';
import { claimsMissingSignatures } from '../identity-correction-state';
import { DEFAULT_POSTAL_AGENT } from '../ops-settings';
import { survivorContent } from '../drv-pack/survivor';
import { survivorPacksSwitchedOff, withSurvivorPacks } from '../survivor-pack';
import { DETAIL_CHANGES } from './contents';
import { detailsOf, type PaperDetails } from './rules';
import { contentOf, versionsOfAll } from './store';

type ClaimRow = typeof claimsTable.$inferSelect;
type Content = Record<string, string>;
type Manifest = { content?: Content; signed?: boolean } | null;

export const PACK_OUT_OF_DATE =
  'this pack is out of date: the client’s details changed and ATLAES is replacing it. Please do not send it. If it was already sent, tell ATLAES the date.';

/** Printed by a pack, but on no page that the client signs. */
const PACK_ONLY = ['passportIssueDate', 'passportExpiryDate', 'phone'] as const;

/**
 * Names what the pack prints of the claim, field by field, kept in its
 * manifest. By field, so that one added here later does not make every
 * pack built before look out of date.
 */
export const packContent = async (claim: ClaimRow): Promise<Content> =>
  hashes(await contentOf<ClaimRow>(claim));

function hashes(claim: ClaimRow & PaperDetails): Content {
  const values = {
    ...detailsOf(
      claim.handlingRoute === 'direct' ? 'direct_forms' : 'a1310',
      claim
    ),
    ...Object.fromEntries(PACK_ONLY.map((f) => [f, claim[f] ?? null])),
    v0901Answers: claim.v0901Answers ?? null,
    ...survivorContent(claim),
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
  built: Content | undefined,
  claim: ClaimRow
): Promise<boolean> => fits(built, await packContent(claim));

export const fits = (built: Content | undefined, now: Content): boolean =>
  Object.entries(built ?? {}).every(
    ([field, key]) => !(field in now) || now[field] === key
  );

/**
 * What the audit log says each time a posting date was saved. These entries
 * set their time under the claim's lock: the default is the start of the
 * transaction, which can be before an answer it waited for.
 */
const DATE_SAVED = [
  'client_updates_submitted',
  'client_updates_submission_moved',
  'client_updates_submission_confirmed',
  'claim_filed_again',
  'claim_filing_date_corrected',
];

/**
 * The firm knows best: after its last "not posted" a date counts only if
 * staff saved one later, also once the hold has ended. Compared are the
 * times of saving, so a posting on the same day counts. The firm's own
 * record of the posting always stands. The audit log is read only for
 * claims with such an answer.
 */
const dateStands = sql`(${claimCase.lawFirmSubmittedAt} is not null or case
  when not exists (
    select 1 from ${correctionHolds} h
    where h.claim_id = ${claimCase.id} and h.firm_answer = 'not_posted'
  ) then true
  else exists (
    select 1 from ${auditLogs} a
    where a.resource = 'claim' and a.resource_id = ${claimCase.id}
      and a.action in (${sql.join(
        DATE_SAVED.map((action) => sql`${action}`),
        sql`, `
      )})
      and a.details->>'draftOnly' is distinct from 'true'
      and a.created_at > (
        select max(h.firm_answered_at) from ${correctionHolds} h
        where h.claim_id = ${claimCase.id} and h.firm_answer = 'not_posted'
      )
  ) end)`;

/** Its date was saved before the firm's last "not posted". */
export const dateOverruled = (
  claimId: string,
  exec: any = db
): Promise<boolean> =>
  whenTableExists(
    () =>
      exec.transaction(async (tx: any) => {
        const rows = await tx
          .select({ id: claimCase.id })
          .from(claimCase)
          .where(
            and(
              eq(claimCase.id, claimId),
              isNotNull(claimCase.submissionDate),
              sql`not ${dateStands}`
            )
          );
        return rows.length > 0;
      }),
    false
  );

/**
 * Of these claims, those with a recorded posting date, whoever recorded it:
 * staff can do it without the law firm's portal, and then only the date
 * says so. Not while a full second application is being prepared after a
 * rejection: that one needs signatures that are right today. And not on
 * the direct route: there the recorded dispatch says it, and that asks
 * whether the pack was sent before a change. And not a date that the firm
 * overruled with "not posted" (`dateStands`).
 */
export function postedByDate(
  claimIds: string[],
  exec: any = db
): Promise<Set<string>> {
  if (!claimIds.length) return Promise.resolve(new Set());
  return whenTableExists(
    () =>
      exec.transaction(async (tx: any) => {
        const fullRefiling = tx
          .select({ id: claimRefilings.id })
          .from(claimRefilings)
          .innerJoin(
            drvRejections,
            eq(drvRejections.id, claimRefilings.rejectionId)
          )
          .where(
            and(
              eq(claimRefilings.claimId, claimCase.id),
              ne(claimRefilings.state, 'filed'),
              isNotNull(claimRefilings.fullPackReason),
              eq(drvRejections.state, 'recorded'),
              eq(drvRejections.nextAction, 'schedule_resubmission'),
              // A leftover: the application was filed again since.
              notExists(
                tx
                  .select({ id: claimFilings.id })
                  .from(claimFilings)
                  .where(
                    and(
                      eq(claimFilings.claimId, claimRefilings.claimId),
                      sql`${claimRefilings.rejectionId} = any(${claimFilings.answeredRejections})`
                    )
                  )
              )
            )
          );
        const rows: { id: string }[] = await tx
          .select({ id: claimCase.id })
          .from(claimCase)
          .where(
            and(
              inArray(claimCase.id, claimIds),
              isNotNull(claimCase.submissionDate),
              or(
                isNull(claimCase.handlingRoute),
                ne(claimCase.handlingRoute, 'direct')
              ),
              notExists(fullRefiling),
              dateStands
            )
          );
        return new Set(rows.map((r) => r.id));
      }),
    new Set<string>()
  );
}

type Posting = Pick<
  ClaimRow,
  'id' | 'lawFirmSubmittedAt' | 'submissionDispatchedAt'
>;

/**
 * Which of these claims are posted or sent: recorded by the firm or by
 * staff, or the firm said so. The number of queries does not grow.
 */
export async function postedOf(
  claims: Posting[],
  exec: any = db
): Promise<Set<string>> {
  const recorded = (c: Posting) =>
    !!(c.lawFirmSubmittedAt || c.submissionDispatchedAt);
  const rest = claims.filter((c) => !recorded(c)).map((c) => c.id);
  return new Set([
    ...claims.filter(recorded).map((c) => c.id),
    ...(await postedByDate(rest, exec)),
    ...(rest.length ? await heldAsPosted(rest, exec) : []),
  ]);
}

export const isPosted = async (
  claim: Posting,
  exec: any = db
): Promise<boolean> => (await postedOf([claim], exec)).has(claim.id);

export const packOutOfDate = async (
  claimId: string,
  exec: any = db
): Promise<boolean> => (await packsOutOfDate([claimId], exec)).has(claimId);

/** Which of these claims; the number of queries does not grow with them. */
export async function packsOutOfDate(
  claimIds: string[],
  exec: any = db
): Promise<Set<string>> {
  const out = new Set<string>();
  if (!claimIds.length) return out;
  const rows: ClaimRow[] = await exec
    .select()
    .from(claimsTable)
    .where(inArray(claimsTable.id, claimIds));
  const posted = await postedOf(rows, exec);
  const claims = await withSurvivorPacks(
    rows.filter(
      (c) => resolveCaseType(c) === 'drv_refund' && !posted.has(c.id)
    ),
    exec
  );
  if (!claims.length) return out;
  const ids = claims.map((c) => c.id);
  const unsigned = await claimsMissingSignatures(ids, exec);
  const versions = await versionsOfAll(ids, exec);
  const switchedOff = await survivorPacksSwitchedOff(claims, exec);
  for (const claim of claims) {
    const m = claim.submissionPackManifest as Manifest;
    // A direct pack can be built with empty signature lines, for reading.
    const forReading = claim.handlingRoute === 'direct' && m?.signed === false;
    const builtAt = claim.submissionPackGeneratedAt;
    if (
      (!forReading && unsigned.has(claim.id)) ||
      switchedOff.has(claim.id) ||
      (claim.submissionPackS3Key &&
        builtAt &&
        (!(await sameAsBuilt(m?.content, claim)) ||
          versions.some(
            (v) =>
              v.claimId === claim.id &&
              v.state === 'authorised' &&
              (v.source === 'online' || v.source === 'paper') &&
              v.authorisedAt! > builtAt
          )))
    )
      out.add(claim.id);
  }
  return out;
}

/**
 * When did the released direct pack go out of date? The first change since
 * the release after which the claim no longer said what the pack prints: the
 * logged changes are taken back, the newest first, until it does again.
 * Null when no change was logged.
 */
export async function outOfDateSince(
  claim: ClaimRow,
  exec: any = db
): Promise<Date | null> {
  const changes: { at: Date; action: string; details: unknown }[] = await exec
    .select({
      at: auditLogs.createdAt,
      action: auditLogs.action,
      details: auditLogs.details,
    })
    .from(auditLogs)
    .where(
      and(
        gt(auditLogs.createdAt, claim.directPackReleasedAt!),
        or(
          and(
            eq(auditLogs.resourceId, claim.id),
            inArray(auditLogs.action, DETAIL_CHANGES)
          ),
          and(
            eq(auditLogs.action, 'ops_setting_updated'),
            sql`${auditLogs.details}->>'key' = 'postal_agent'`
          )
        )
      )
    )
    .orderBy(desc(auditLogs.createdAt));
  let then: PaperDetails & ClaimRow = await contentOf<ClaimRow>(claim, exec);
  const states = changes.map(({ at, action, details }) => {
    const before = (details as { before?: any } | null)?.before;
    then = {
      ...then,
      ...(action === 'ops_setting_updated'
        ? { postalAgent: before ?? DEFAULT_POSTAL_AGENT }
        : action === 'claim_v0901_answers_updated'
          ? { v0901Answers: before ?? null }
          : before),
    };
    return { at, content: hashes(then) };
  });
  // A pack from before the content was kept: what the claim said then.
  const built =
    (claim.submissionPackManifest as Manifest)?.content ??
    states.at(-1)?.content;
  return (
    (states.find((s) => fits(built, s.content)) ?? states.at(-1))?.at ?? null
  );
}

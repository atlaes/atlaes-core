/**
 * The filings of a claim (launch task 96, part a) against PostgreSQL: what
 * the migration does to claims that are there, that a claim with one filing
 * reads as before, and what a real second filing starts and keeps.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { letterWorld } from '../../test/letters';
import { claimFilings } from '../../drizzle/schema/claim-filings';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  clientContactLog,
  clientUpdateTasks,
} from '../../drizzle/schema/client-updates';
import { drvRejections } from '../../drizzle/schema/drv-rejections';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { ClientUpdatesService } from '../client-updates';
import { claimCase } from '../client-updates/case-columns';
import {
  addCalendarMonths,
  addDays,
  initialNextUpdateDue,
} from '../client-updates/schedule';
import { hasRecordedRejection } from '../drv-rejections/lookup';
import { publishedStatuses } from '../drv-rejections/published';
import { LawFirmService } from '../law-firm';
import { OfficeCallsService } from '../office-calls';
import { todayBerlin } from '../payout-flow/deadlines';
import {
  correctLaterFiling,
  prepareLaterFiling,
  saveLaterFiling,
  type LaterFilingInput,
} from './later';
import { currentFiling, filingsOf, keepFirstFiling } from './index';

const w = letterWorld();
const today = todayBerlin();
const FIRST = addDays(today, -250);
const SECOND = addDays(today, -3);
const at = (day: string) => new Date(`${day}T12:00:00Z`);

beforeAll(() => w.start());
afterAll(async () => {
  await db.delete(staffTasks).where(eq(staffTasks.sourceType, 'drv_rejection'));
  await w.stop();
});

const caseOf = async (id: string) => (await ClientUpdatesService.getCase(id))!;
const rows = (id: string) =>
  db
    .select()
    .from(claimFilings)
    .where(eq(claimFilings.claimId, id))
    .orderBy(claimFilings.number);

/** Posted by the firm the normal way, its updates running. */
async function posted(day = FIRST) {
  const c = await w.newCase({
    lawFirmSubmittedAt: at(day),
    lawFirmSubmissionSavedAt: at(day),
    lawFirmSubmissionChannel: 'post',
    lawFirmDownloadedAt: at(addDays(day, -1)),
    submissionPackS3Key: 'packs/first.pdf',
    lawFirmRef: 'AZ-1',
    drvOffice: 'DRV Test',
  });
  await ClientUpdatesService.onSubmitted(c.id, day);
  return c;
}

async function rejected(day = FIRST) {
  const c = await posted(day);
  const letter = await w.clientLetter(
    c,
    c.letter.replace(
      /Bitte senden.*/,
      'Ihr Antrag auf Beitragserstattung wird abgelehnt. Die Wartezeit ist nicht erfuellt.'
    )
  );
  const [row] = await db
    .select()
    .from(drvRejections)
    .where(eq(drvRejections.letterId, letter.id));
  const r = await w.call(
    'manager',
    'POST',
    `/admin/rejections/letters/${letter.id}/record`,
    {
      version: row.version,
      decisionDate: addDays(today, -100),
      filedOn: day,
      filingReference: 'AZ-1',
      reason: 'waiting_period',
      nextAction: 'schedule_resubmission',
      ownerId: w.ids.case_manager,
      nextDate: today,
      resubmitFrom: addDays(today, 30),
    }
  );
  expect(r.status).toBe(200);
  return { ...c, rejectionId: row.id as string, letterId: letter.id };
}

const input = (
  over: Partial<LaterFilingInput> = {}
): Omit<LaterFilingInput, 'rejectionId' | 'stoppedBy'> => ({
  filedOn: SECOND,
  route: 'law_firm',
  channel: 'post',
  reference: 'AZ-1',
  packS3Key: 'packs/second.pdf',
  releasedAt: at(addDays(SECOND, -2)),
  downloadedAt: at(addDays(SECOND, -1)),
  evidenceDocumentId: null,
  evidenceNote: 'Posting receipt 123',
  ...over,
});
async function fileAgain(id: string, over: Partial<LaterFilingInput> = {}) {
  const [r] = await db
    .select({ id: drvRejections.id })
    .from(drvRejections)
    .where(eq(drvRejections.claimId, id));
  const i = { ...input(over), rejectionId: r?.id ?? id, stoppedBy: [] };
  const p = await prepareLaterFiling(id, i.filedOn, i.rejectionId);
  return db.transaction((tx: any) =>
    saveLaterFiling(tx, p, i, {
      actorId: w.ids.manager,
      triggeredBy: 'admin',
    })
  );
}

describe('the migration', () => {
  const statements = readFileSync(
    join(__dirname, '../../drizzle/migrations/0120_claim_filings.sql'),
    'utf8'
  ).split('--> statement-breakpoint');
  const run = async () => {
    for (const s of statements) await db.execute(sql.raw(s));
  };
  const claimsAsStored = (ids: string[]) =>
    db
      .select({ c: sql`to_jsonb(${sql.raw('"claims"."claims"')}.*)::text` })
      .from(claimsTable)
      .where(inArray(claimsTable.id, ids))
      .orderBy(claimsTable.id);

  it('makes the posting of every claim its first filing, twice the same', async () => {
    const firm = await posted();
    const direct = await w.newCase({
      handlingRoute: 'direct',
      submissionDispatchedAt: at(FIRST),
      submissionDispatchMethod: 'registered_mail',
      // Somebody whose account is gone.
      submissionDispatchRecordedBy: '00000000-0000-4000-8000-000000000001',
    });
    const dateOnly = await w.newCase({ handlingRoute: null });
    await db
      .update(claimCase)
      .set({ submissionDate: FIRST })
      .where(eq(claimCase.id, dateOnly.id));
    const open = await w.newCase();
    const ids = [firm.id, direct.id, dateOnly.id, open.id];
    await db.delete(claimFilings).where(inArray(claimFilings.claimId, ids));

    const before = await claimsAsStored(ids);
    await run();
    expect(await rows(firm.id)).toMatchObject([
      {
        number: 1,
        filedOn: FIRST,
        route: 'law_firm',
        channel: 'post',
        reference: 'AZ-1',
        packS3Key: 'packs/first.pdf',
      },
    ]);
    expect(await rows(direct.id)).toMatchObject([
      { filedOn: FIRST, route: 'direct', channel: 'registered_mail' },
    ]);
    expect(await rows(dateOnly.id)).toMatchObject([
      { filedOn: FIRST, route: null },
    ]);
    expect(await rows(open.id)).toEqual([]);

    const once = await Promise.all(ids.map(rows));
    await run();
    expect(await Promise.all(ids.map(rows))).toEqual(once);
    expect(await claimsAsStored(ids)).toEqual(before);
  });

  it('leaves claims of the other services alone, also after an earlier run', async () => {
    const day = { lawFirmSubmittedAt: at(FIRST) };
    const others = [
      await w.newCase({ caseType: 'bav_cashout', ...day }),
      await w.newCase({
        caseType: 'bav_cashout',
        handlingRoute: 'direct',
        submissionDispatchedAt: at(FIRST),
      }),
      await w.newCase({ caseType: 'vbl_refund', ...day }),
      await w.newCase({ caseType: null, pensionType: 'private', ...day }),
      await w.newCase({ caseType: null, ...day }),
    ];
    const gpr = await posted();
    const ids = others.map((c) => c.id);
    // What an earlier run of this file may have written.
    await db
      .insert(claimFilings)
      .values(ids.map((claimId) => ({ claimId, number: 1, filedOn: FIRST })));
    const before = await claimsAsStored(ids);
    const own = await rows(gpr.id);
    for (let i = 0; i < 2; i++) {
      await run();
      for (const id of ids) expect(await rows(id)).toEqual([]);
      expect(await rows(gpr.id)).toEqual(own);
    }
    expect(await claimsAsStored(ids)).toEqual(before);
    // Nor does the platform write one for a new posting.
    for (const id of ids) {
      await keepFirstFiling(id);
      expect(await rows(id)).toEqual([]);
    }
  });

  it('writes the same row as the platform does for a new posting', async () => {
    const c = await posted();
    const [own] = await rows(c.id);
    await db.delete(claimFilings).where(eq(claimFilings.claimId, c.id));
    await run();
    const [migrated] = await rows(c.id);
    const facts = ({ id: _i, updatedAt: _u, ...f }: any) => f;
    expect(facts(migrated)).toEqual(facts(own));
  });

  it('keeps the rows of a claim that was filed again', async () => {
    const c = await rejected();
    await fileAgain(c.id);
    const before = await rows(c.id);
    await run();
    expect(await rows(c.id)).toEqual(before);
  });
});

describe('a claim with one filing', () => {
  it('reads the same with and without its filing row', async () => {
    const c = await posted(addDays(today, -200));
    await db.insert(clientContactLog).values({
      claimId: c.id,
      type: 'written_reminder',
      channel: 'letter',
      contactDate: addDays(today, -20),
      outcome: 'Reminder sent',
      loggedByName: 'Test',
    } as any);
    const read = async () => ({
      account: await ClientUpdatesService.getAccountCase(c.userId),
      dates: await OfficeCallsService.dates(c.id),
      rejections: (
        await w.call('manager', 'GET', `/admin/rejections/claims/${c.id}`)
      ).body,
      updates: await caseOf(c.id),
      facts: await (ClientUpdatesService as any).templateFacts(
        await caseOf(c.id)
      ),
      current: { ...(await currentFiling(c.id)), recordedAt: null },
    });
    const withRow = await read();
    expect(withRow.rejections.filing.filedOn).toBe(addDays(today, -200));
    expect(withRow.facts.facts.contacts).toHaveLength(1);
    expect(await rows(c.id)).toHaveLength(1);
    await db.delete(claimFilings).where(eq(claimFilings.claimId, c.id));
    const withoutRow = await read();
    expect(withoutRow).toEqual(withRow);
    expect(withRow.current.filedOn).toBe(addDays(today, -200));
  });

  it('follows a corrected posting date', async () => {
    const c = await posted();
    const right = addDays(FIRST, 2);
    await LawFirmService.correctPostingDate(
      c.id,
      { id: w.ids.manager, email: 'm@example.com' },
      { date: right, reason: 'Typed wrong' }
    );
    expect(await rows(c.id)).toMatchObject([{ number: 1, filedOn: right }]);
    expect((await caseOf(c.id)).submissionDate).toBe(right);
  });

  it('has no filing before it was posted', async () => {
    const c = await w.newCase();
    await keepFirstFiling(c.id);
    expect(await currentFiling(c.id)).toBeNull();
    expect(await rows(c.id)).toEqual([]);
  });

  it('a recorded rejection with a planned date starts nothing', async () => {
    const c = await rejected();
    expect(await rows(c.id)).toHaveLength(1);
    expect(await caseOf(c.id)).toMatchObject({
      submissionDate: FIRST,
      clientUpdateStopReason: 'office_rejection',
    });
  });
});

describe('a second filing', () => {
  it('starts the clock once and keeps the first filing', async () => {
    const c = await rejected();
    const claimBefore = await w.one(claimsTable, eq(claimsTable.id, c.id));
    await fileAgain(c.id);

    expect(await filingsOf(c.id)).toMatchObject([
      { number: 1, filedOn: FIRST, packS3Key: 'packs/first.pdf' },
      {
        number: 2,
        filedOn: SECOND,
        packS3Key: 'packs/second.pdf',
        answeredRejections: [c.rejectionId],
      },
    ]);
    const row = await caseOf(c.id);
    expect(row).toMatchObject({
      submissionDate: SECOND,
      nextClientUpdateDue: initialNextUpdateDue(SECOND),
      clientUpdateStoppedAt: null,
      clientUpdateStopReason: null,
      seniorReviewTaskCreatedAt: null,
      nextOfficeAction: {
        type: 'status_enquiry',
        dueDate: addCalendarMonths(SECOND, 3),
      },
    });
    // The first pack stays closed: its dates do not move.
    const claimAfter = await w.one(claimsTable, eq(claimsTable.id, c.id));
    for (const k of [
      'lawFirmSubmittedAt',
      'lawFirmSubmissionSavedAt',
      'lawFirmReleasedAt',
      'submissionPackS3Key',
      'status',
    ])
      expect(claimAfter[k]).toEqual(claimBefore[k]);

    // The same dispatch again makes no third filing and moves nothing.
    await expect(fileAgain(c.id)).rejects.toThrow(/No rejection is recorded/);
    expect(await rows(c.id)).toHaveLength(2);

    const m0 = (
      await db
        .select()
        .from(clientUpdateTasks)
        .where(
          and(
            eq(clientUpdateTasks.claimId, c.id),
            eq(clientUpdateTasks.status, 'open')
          )
        )
    ).filter((t: any) => t.templateKey === 'M0');
    expect(m0).toHaveLength(1);
    expect(m0[0].sentAt).toBeNull();
  });

  it('two people recording it at once make one filing', async () => {
    const c = await rejected();
    const done = await Promise.allSettled([fileAgain(c.id), fileAgain(c.id)]);
    expect(done.filter((d) => d.status === 'fulfilled')).toHaveLength(1);
    expect(await rows(c.id)).toHaveLength(2);
  });

  it('is read by the account, the calls and the rejection', async () => {
    const c = await rejected();
    const before = await OfficeCallsService.dates(c.id);
    expect(before.warnings).toHaveLength(1);
    expect(before.elapsed!.percent).toBeGreaterThan(100);
    await fileAgain(c.id);

    const after = await OfficeCallsService.dates(c.id);
    expect(after.warnings).toEqual([]);
    expect(after.elapsed).toMatchObject({ postedOn: SECOND, months: 0 });
    expect(await hasRecordedRejection(c.id)).toBe(false);
    expect(
      (await w.call('manager', 'GET', `/admin/rejections/claims/${c.id}`)).body
        .filing.filedOn
    ).toBe(SECOND);
    const account = (await ClientUpdatesService.getAccountCase(c.userId))!;
    expect(account).toMatchObject({ submissionDate: SECOND, rejection: null });
    expect(
      account.activity.filter((a) => a.kind === 'submitted').map((a) => a.date)
    ).toEqual([SECOND, FIRST]);
    // The objection deadline goes on by itself; the refiling step is over.
    expect(await w.taskOf(`objection_deadline:${c.rejectionId}`)).toMatchObject(
      { status: 'open' }
    );
    expect(await w.taskOf(`rejection_next:${c.rejectionId}`)).toMatchObject({
      status: 'done',
    });
  });

  it('drops a published rejection from the account, not from its history', async () => {
    const c = await rejected();
    await db.execute(sql`insert into claims.drv_rejection_messages
      (rejection_id, claim_id, rejection_version, kind, text_version, status, subject, body, account_heading, account_body, sent_at)
      values (${c.rejectionId}, ${c.id}, 2, 'waiting_period', 't', 'sent', 's', 'b', 'Waiting', 'Text', now())`);
    expect((await publishedStatuses([c.id])).size).toBe(1);
    await fileAgain(c.id);
    expect((await publishedStatuses([c.id])).size).toBe(0);
    expect(
      (await ClientUpdatesService.getAccountCase(c.userId))!.rejection
    ).toBeNull();
  });

  it('keeps a date the client was promised and an action staff entered', async () => {
    const c = await rejected();
    const promise = addDays(today, 4);
    const own = {
      id: 'own',
      type: 'follow_up' as const,
      label: 'Ask for the missing page',
      dueDate: addDays(today, 6),
      owner: 'Team',
      status: 'open' as const,
    };
    await db
      .update(claimCase)
      .set({ nextClientUpdateDue: promise, nextOfficeAction: own })
      .where(eq(claimCase.id, c.id));
    await db.insert(clientUpdateTasks).values({
      claimId: c.id,
      kind: 'client_update_draft',
      trigger: 'contact',
      assignedTo: 'Team',
      dueDate: today,
      status: 'sent',
      sentAt: new Date(),
      promisedUpdateDate: promise,
    });
    await fileAgain(c.id);
    expect(await caseOf(c.id)).toMatchObject({
      submissionDate: SECOND,
      nextClientUpdateDue: promise,
      nextOfficeAction: { id: 'own' },
    });
  });

  it('does not use calls about the first application in new texts', async () => {
    const c = await rejected();
    await db.insert(clientContactLog).values({
      claimId: c.id,
      type: 'written_reminder',
      channel: 'letter',
      contactDate: addDays(today, -120),
      outcome: 'Reminder sent',
      loggedByName: 'Test',
    } as any);
    const facts = async () =>
      (await (ClientUpdatesService as any).templateFacts(await caseOf(c.id)))
        .facts;
    expect((await facts()).contacts).toHaveLength(1);
    await fileAgain(c.id);
    expect(await facts()).toMatchObject({
      contacts: [],
      sent: [],
      review: null,
      officeRejected: false,
    });
  });

  it('an old posting date or a late retry cannot move the new clock', async () => {
    const c = await rejected();
    await fileAgain(c.id);
    await ClientUpdatesService.onSubmitted(c.id, FIRST);
    expect((await caseOf(c.id)).submissionDate).toBe(SECOND);
    await expect(
      ClientUpdatesService.recordSubmission(
        c.id,
        { date: FIRST, reason: 'x' },
        { id: w.ids.manager, email: 'm@example.com' }
      )
    ).rejects.toThrow(/filed again/);
    const right = addDays(FIRST, 1);
    await LawFirmService.correctPostingDate(
      c.id,
      { id: w.ids.manager, email: 'm@example.com' },
      { date: right, reason: 'Typed wrong' }
    );
    expect((await caseOf(c.id)).submissionDate).toBe(SECOND);
    expect((await filingsOf(c.id)).map((f) => f.filedOn)).toEqual([
      right,
      SECOND,
    ]);
  });

  it('a wrong date of the new filing is corrected with its clock', async () => {
    const c = await rejected();
    await fileAgain(c.id);
    const right = addDays(SECOND, 1);
    await expect(
      correctLaterFiling(c.id, { filedOn: FIRST, reason: 'x' }, w.ids.manager)
    ).rejects.toThrow(/filing before it/);
    await correctLaterFiling(
      c.id,
      { filedOn: right, reason: 'Receipt says so' },
      w.ids.manager
    );
    expect(await caseOf(c.id)).toMatchObject({
      submissionDate: right,
      nextClientUpdateDue: initialNextUpdateDue(right),
      nextOfficeAction: { dueDate: addCalendarMonths(right, 3) },
    });
    expect((await currentFiling(c.id))!.filedOn).toBe(right);
  });

  it('changing the old entry afterwards stops nothing', async () => {
    const c = await rejected();
    await fileAgain(c.id);
    const [r] = await db
      .select()
      .from(drvRejections)
      .where(eq(drvRejections.id, c.rejectionId));
    const again = await w.call(
      'manager',
      'POST',
      `/admin/rejections/letters/${c.letterId}/record`,
      {
        version: r.version,
        decisionDate: r.decisionDate,
        filedOn: FIRST,
        filingReference: 'AZ-1 corrected',
        reason: 'waiting_period',
        nextAction: 'schedule_resubmission',
        ownerId: w.ids.case_manager,
        nextDate: today,
        resubmitFrom: addDays(today, 30),
      }
    );
    expect(again.status).toBe(200);
    expect((await caseOf(c.id)).clientUpdateStoppedAt).toBeNull();
    expect(await w.taskOf(`rejection_next:${c.rejectionId}`)).toMatchObject({
      status: 'done',
    });
  });

  it('needs proof, a rejection and a date after both', async () => {
    const c = await rejected();
    await expect(fileAgain(c.id, { evidenceNote: ' ' })).rejects.toThrow(
      /proof/
    );
    await expect(
      fileAgain(c.id, { filedOn: addDays(today, 1) })
    ).rejects.toThrow(/future/);
    await expect(
      fileAgain(c.id, { filedOn: addDays(today, -101) })
    ).rejects.toThrow(/check the date/);
    const plain = await posted();
    await expect(fileAgain(plain.id)).rejects.toThrow(/No rejection/);
    expect(await rows(c.id)).toHaveLength(1);
    expect((await caseOf(c.id)).submissionDate).toBe(FIRST);
  });

  it('on a closed claim the fact is kept and nobody is written to', async () => {
    const c = await rejected();
    await db
      .update(claimsTable)
      .set({ status: 'rejected' })
      .where(eq(claimsTable.id, c.id));
    await ClientUpdatesService.onStatusChanged(c.id, 'rejected');
    await fileAgain(c.id);
    expect(await caseOf(c.id)).toMatchObject({
      submissionDate: SECOND,
      clientUpdateStopReason: 'rejected',
    });
    const open = await db
      .select()
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, c.id),
          eq(clientUpdateTasks.status, 'open')
        )
      );
    expect(open).toEqual([]);
  });
});

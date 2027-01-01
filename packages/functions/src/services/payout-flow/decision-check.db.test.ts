/**
 * A refund decision is internal until it is checked (launch task 90): one
 * file, one check, published once.
 *   pnpm vitest run src/services/payout-flow/decision-check.db.test.ts
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';

const ocr = vi.hoisted(() => ({ details: {} as Record<string, unknown> }));
vi.mock('../drv-refund-decision-extraction', async (original) => ({
  ...(await original<object>()),
  extractDrvRefundDecisionDetails: vi.fn(async () => ({
    details: ocr.details,
    confidence: {},
    missingFields: [],
    model: 'test',
    rawText: '',
  })),
}));
vi.mock('../../utils/s3', async (original) => ({
  ...(await original<object>()),
  uploadFile: vi.fn(async () => undefined),
  downloadFile: vi.fn(async () => Buffer.from('%PDF-1.4\n%%EOF')),
  getPresignedUrl: vi.fn(async () => 'https://files.example.com/x'),
}));

import { db } from '../../utils/db';
import {
  auditLogs,
  documents,
  lawFirms,
  users,
} from '../../drizzle/schema/shared';
import { claimDocuments, claimsTable } from '../../drizzle/schema/claims';
import { clientLetters } from '../../drizzle/schema/client-updates';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { payoutDecisions } from '../../drizzle/schema/payout';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { claimCase } from '../client-updates/case-columns';
import * as clientMail from '../client-updates/emails/send';
import { listOwnDocuments } from '../own-documents';
import { caseFiles, decisionFindings } from './decision-check';
import { PayoutEscrowService } from './escrow';
import { PayoutFlowService } from '.';

const tag = Math.random().toString(36).slice(2, 8);
const claimIds: string[] = [];
const userIds: string[] = [];
let firmId = '';
let manager = { id: '' };
let caseManager = { id: '' };
const GOOD = {
  isRefundDecision: true,
  applicantName: 'Mei Tanaka',
  insuranceNumber: '12 010190 T 512',
  decisionDate: '2026-12-01',
  refundAmount: '5000.00',
  drvOffice: 'DRV Test',
};

async function user(name: string, role = 'user') {
  const [u] = await db
    .insert(users)
    .values({
      email: `check-${name}-${tag}@e2e.test`,
      emailVerified: true,
      role,
    })
    .returning();
  userIds.push(u.id);
  return { id: u.id as string };
}
async function setup(set: object = {}) {
  const u = await user(`c${claimIds.length}`);
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: u.id,
      status: 'processing',
      caseType: 'drv_refund',
      handlingRoute: 'law_firm',
      firstName: 'Mei',
      lastName: 'Tanaka',
      vsnr: '12010190T512',
      ...set,
    })
    .returning();
  claimIds.push(c.id);
  return { id: c.id as string, userId: u.id };
}
const document = async (userId: string, documentType = 'client_letter') =>
  (
    await db
      .insert(documents)
      .values({
        userId,
        fileName: 'letter.pdf',
        fileType: 'application/pdf',
        fileSize: 14,
        s3Key: `test/${Math.random()}.pdf`,
        documentType,
        status: 'completed',
      })
      .returning()
  )[0].id as string;
/** A letter the client uploaded, already on the case. */
async function clientLetter(c: { id: string; userId: string }) {
  const documentId = await document(c.userId);
  await db.insert(clientLetters).values({ claimId: c.id, documentId });
  return documentId;
}
const record = (c: { id: string }, documentId: string) =>
  PayoutFlowService.recordDecisionFromFile(
    c.id,
    documentId,
    { receivedAt: '2026-12-05', verifyFirst: true },
    caseManager
  );
const publish = (
  c: { id: string },
  decisionId: string,
  over: object = {},
  who = caseManager
) =>
  PayoutFlowService.publishDecision(
    c.id,
    decisionId,
    { receivedAt: '2026-12-05', ...over },
    who
  );
const decision = async (id: string) =>
  (
    await db.select().from(payoutDecisions).where(eq(payoutDecisions.id, id))
  )[0];
const alerts = async (claimId: string) =>
  (
    await db
      .select()
      .from(payoutTasks)
      .where(
        and(eq(payoutTasks.claimId, claimId), eq(payoutTasks.status, 'open'))
      )
  ).map((t) => t.kind);
const roles = async (claimId: string) =>
  (
    await db
      .select()
      .from(claimDocuments)
      .where(eq(claimDocuments.claimId, claimId))
  ).map((d) => [d.documentId, d.documentRole]);

beforeAll(async () => {
  manager = await user('manager', 'admin');
  caseManager = await user('cm', 'admin');
  await db.insert(staffRoles).values([
    { userId: manager.id, role: 'manager' },
    { userId: caseManager.id, role: 'case_manager' },
  ]);
  const [f] = await db
    .insert(lawFirms)
    .values({ name: `Check firm ${tag}`, slug: `check-${tag}` } as any)
    .returning();
  firmId = f.id;
});
beforeEach(() => {
  ocr.details = { ...GOOD };
});
afterAll(async () => {
  await db.delete(staffTasks).where(inArray(staffTasks.claimId, claimIds));
  await db.delete(lawFirmLetters).where(eq(lawFirmLetters.lawFirmId, firmId));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(documents).where(inArray(documents.userId, userIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(staffRoles).where(inArray(staffRoles.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
});

describe('a decision from a file on the case', () => {
  it('stays internal, uses the same file and is published once', async () => {
    const c = await setup();
    const notice = vi.spyOn(clientMail, 'sendTaskNoticeEmail');
    const documentId = await clientLetter(c);
    const d = await record(c, documentId);

    // Nothing for the client yet, and the case still counts as undecided.
    expect((await decision(d.id)).publishedAt).toBeNull();
    expect(
      (await PayoutFlowService.getClientState(c.userId)).decision
    ).toBeNull();
    const [cc] = await db
      .select({ at: claimCase.decisionReceivedAt })
      .from(claimCase)
      .where(eq(claimCase.id, c.id));
    expect(cc.at).toBeNull();
    expect(await roles(c.id)).toEqual([]);

    // Staff have a task, and the deadline alert does not wait.
    expect(await alerts(c.id)).toEqual(
      expect.arrayContaining(['decision_upload', 'deadline_unverified'])
    );
    expect(notice.mock.calls.map(([m]) => m.subject).join()).not.toContain(
      'verify and publish'
    );
    const view = await PayoutEscrowService.adminView(c.id);
    expect(view.pendingUploads).toHaveLength(1);
    expect(view.pendingUploads[0]).toMatchObject({
      byClient: false,
      receivedAt: '2026-12-05',
      refundAmountEur: 5000,
      findings: [],
    });
    expect(view.decisionFiles).toEqual([]);

    await publish(c, d.id);
    const row = await decision(d.id);
    expect(row.publishedAt).not.toBeNull();
    expect(row.documentId).toBe(documentId);
    expect(await roles(c.id)).toEqual([[documentId, 'drv_refund_decision']]);
    expect(await alerts(c.id)).not.toContain('decision_upload');
    expect(
      await db.select().from(documents).where(eq(documents.userId, c.userId))
    ).toHaveLength(1);
    await expect(publish(c, d.id)).rejects.toMatchObject({ status: 409 });
    expect(await roles(c.id)).toHaveLength(1);
    notice.mockRestore();
  });

  it('only files of this case, and each only once', async () => {
    const [a, b] = [await setup(), await setup()];
    const documentId = await clientLetter(a);
    await expect(record(b, documentId)).rejects.toMatchObject({ status: 404 });
    expect((await caseFiles(a.id)).map((f) => f.origin)).toEqual([
      'client_letter',
    ]);
    const d = await record(a, documentId);
    await publish(a, d.id);
    await expect(record(a, documentId)).rejects.toMatchObject({ status: 404 });
  });

  it('a second one waits until the first is checked', async () => {
    const c = await setup();
    const { decisionId } = await PayoutEscrowService.clientUploadDecision(
      c.userId,
      [new File(['%PDF-1.4'], 'mine.pdf', { type: 'application/pdf' })]
    );
    await expect(record(c, await clientLetter(c))).rejects.toMatchObject({
      status: 409,
      code: 'decision_waiting',
    });
    await publish(c, decisionId);
    // Two clicks at once record one.
    const files = [await clientLetter(c), await clientLetter(c)];
    const done = await Promise.allSettled(files.map((f) => record(c, f)));
    expect(done.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('a freshly uploaded file is not in the client’s own list', async () => {
    const c = await setup();
    const d = await PayoutFlowService.recordDecision(
      c.id,
      {
        file: new File(['%PDF-1.4'], 'b.pdf', { type: 'application/pdf' }),
        receivedAt: '2026-12-05',
        verifyFirst: true,
      },
      caseManager
    );
    expect(await listOwnDocuments(c.userId)).toEqual([]);
    await publish(c, d.id);
    expect(await listOwnDocuments(c.userId)).toHaveLength(1);
  });

  it('other services publish as before', async () => {
    const c = await setup({ caseType: 'bav_cashout' });
    const d = await PayoutFlowService.recordDecision(
      c.id,
      {
        file: new File(['%PDF-1.4'], 'b.pdf', { type: 'application/pdf' }),
        verifyFirst: true,
      },
      caseManager
    );
    expect((await decision(d.id)).publishedAt).not.toBeNull();
  });
});

describe('the day it was received, and two copies', () => {
  const backdate = (id: string, day: string) =>
    db
      .update(payoutDecisions)
      .set({ createdAt: new Date(`${day}T10:00:00Z`) })
      .where(eq(payoutDecisions.id, id));
  const upload = async (c: { userId: string }) =>
    (
      await PayoutEscrowService.clientUploadDecision(c.userId, [
        new File(['%PDF-1.4'], 'mine.pdf', { type: 'application/pdf' }),
      ])
    ).decisionId;

  it('publishing keeps the day ATLAES received it', async () => {
    // A file that came in earlier, recorded today.
    const c = await setup();
    const documentId = await clientLetter(c);
    await db
      .update(documents)
      .set({ createdAt: new Date('2026-12-07T10:00:00Z') })
      .where(eq(documents.id, documentId));
    const d = await record(c, documentId);
    const view = await PayoutEscrowService.adminView(c.id);
    expect(view.pendingUploads[0].atlaesReceivedAt).toBe('2026-12-07');
    // An admin app from before the list still finds its field.
    expect(view.pendingUpload).toEqual(view.pendingUploads[0]);
    await publish(c, d.id);
    expect((await decision(d.id)).atlaesReceivedAt).toBe('2026-12-07');
    expect(
      (await PayoutEscrowService.adminView(c.id)).pendingUpload
    ).toBeNull();

    // A client upload: the day it was uploaded.
    const u = await setup();
    const id = await upload(u);
    await backdate(id, '2026-12-08');
    const [seen] = (await PayoutEscrowService.adminView(u.id)).pendingUploads;
    expect(seen.atlaesReceivedAt).toBe('2026-12-08');
    await publish(u, id);
    expect((await decision(id)).atlaesReceivedAt).toBe('2026-12-08');
  });

  it('two waiting copies: only the later one carries the notice', async () => {
    const c = await setup();
    const first = await record(c, await clientLetter(c));
    await backdate(first.id, '2026-12-07');
    const second = await upload(c);
    await db
      .update(payoutDecisions)
      .set({ decisionDate: '2026-12-01', refundAmountEur: '5000.00' })
      .where(eq(payoutDecisions.id, second));
    const { pendingUploads } = await PayoutEscrowService.adminView(c.id);
    const notes = (id: string) =>
      pendingUploads
        .find((p) => p.decisionId === id)!
        .findings.filter((f) => f.code === 'duplicate')
        .map((f) => f.text);
    expect(notes(first.id)).toEqual([]);
    expect(notes(second)).toHaveLength(1);
    expect(notes(second)[0]).toContain('since 2026-12-07');

    // The copy goes; the client is not asked for a third one.
    await PayoutFlowService.rejectUpload(c.id, second, 'A copy', caseManager);
    const st = await PayoutFlowService.getClientState(c.userId);
    expect(st.decisionRequest).toMatchObject({ open: false });
    await publish(c, first.id);
    expect((await decision(first.id)).publishedAt).not.toBeNull();
  });
});

describe('what does not fit the case', () => {
  it('another person: only a manager, with a reason', async () => {
    const c = await setup();
    ocr.details = {
      ...GOOD,
      applicantName: 'Omar Haddad',
      insuranceNumber: '14010190H514',
    };
    const d = await record(c, await clientLetter(c));
    const [seen] = (await PayoutEscrowService.adminView(c.id)).pendingUploads;
    expect(seen.findings.map((f) => f.code)).toEqual([
      'name',
      'insurance_number',
    ]);
    expect(seen.findings[1].text).toContain('14010190H514');
    await expect(publish(c, d.id)).rejects.toMatchObject({
      status: 409,
      code: 'decision_does_not_fit',
    });
    const why = { conflictReason: 'Name at birth, checked with the client' };
    await expect(publish(c, d.id, why)).rejects.toMatchObject({ status: 403 });
    expect((await decision(d.id)).publishedAt).toBeNull();
    await publish(c, d.id, why, manager);
    const [log] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, c.id),
          eq(auditLogs.action, 'payout_decision_published')
        )
      );
    expect(log.details).toMatchObject({
      ...why,
      findings: ['name', 'insurance_number'],
    });
  });

  it('the same letter again needs a reason; a further award does not', async () => {
    const c = await setup();
    await publish(c, (await record(c, await clientLetter(c))).id);
    const again = await record(c, await clientLetter(c));
    await expect(publish(c, again.id)).rejects.toMatchObject({
      code: 'decision_does_not_fit',
    });
    await PayoutFlowService.rejectUpload(c.id, again.id, 'A copy', caseManager);
    ocr.details = { ...GOOD, decisionDate: '2026-12-20', refundAmount: '800' };
    const further = await record(c, await clientLetter(c));
    await PayoutFlowService.publishDecision(
      c.id,
      further.id,
      { receivedAt: '2026-12-22' },
      caseManager
    );
    expect((await decision(further.id)).publishedAt).not.toBeNull();
  });

  it('is not published without the decision date, whatever the reason', async () => {
    const c = await setup();
    ocr.details = { ...GOOD, decisionDate: null };
    const d = await record(c, await clientLetter(c));
    for (const who of [caseManager, manager])
      await expect(
        publish(c, d.id, { conflictReason: 'It is right' }, who)
      ).rejects.toMatchObject({ status: 409, code: 'decision_date_missing' });
    expect((await decision(d.id)).publishedAt).toBeNull();
    await expect(
      publish(c, d.id, { decisionDate: '2026-13-01' })
    ).rejects.toThrow('Invalid decisionDate');
    // A day after the receipt does not fit, as with a recorded date.
    await expect(
      publish(c, d.id, { decisionDate: '2026-12-06' })
    ).rejects.toMatchObject({ code: 'decision_does_not_fit' });
    await publish(c, d.id, { decisionDate: '2026-12-01' });
    const row = await decision(d.id);
    expect(row.publishedAt).not.toBeNull();
    expect(row.decisionDate).toBe('2026-12-01');
  });

  it('keeps a date once published; another day can be entered', async () => {
    const c = await setup();
    const d = await record(c, await clientLetter(c));
    const correct = (id: string, patch: object) =>
      PayoutFlowService.updateDecision(c.id, id, patch, manager);
    const day = async (id: string) => (await decision(id)).decisionDate;
    // Not published yet: as before.
    await correct(d.id, { decisionDate: null });
    expect(await day(d.id)).toBeNull();
    await publish(c, d.id, { decisionDate: '2026-12-01' });
    await expect(
      correct(d.id, { decisionDate: null, office: 'DRV Other' })
    ).rejects.toMatchObject({ status: 409, code: 'decision_date_missing' });
    expect(await day(d.id)).toBe('2026-12-01');
    await correct(d.id, { decisionDate: '2026-12-02' });
    expect(await day(d.id)).toBe('2026-12-02');
    // One that was published without a date stays as it is.
    await db
      .update(payoutDecisions)
      .set({ decisionDate: null })
      .where(eq(payoutDecisions.id, d.id));
    await correct(d.id, { decisionDate: null, office: 'DRV Other' });
    expect(await decision(d.id)).toMatchObject({
      decisionDate: null,
      office: 'DRV Other',
    });
  });

  it('amounts and missing details are shown, but hold nothing', () => {
    const found = decisionFindings({
      claim: {
        claimId: 'c',
        firstName: 'Mei',
        lastName: 'Tanaka',
        birthName: null,
        vsnr: null,
        svNummer: null,
        lawFirmRef: null,
      },
      decision: {
        id: 'd',
        decisionDate: null,
        receivedAt: '2026-12-05',
        office: null,
        refundAmountEur: '5000.00',
        read: { applicantName: 'TANAKA, Mei', refundAmount: '5100.00' },
      },
      others: [],
      receivedEur: 4900,
    });
    expect(found.map((f) => [f.code, f.blocking])).toEqual([
      ['amount_read', false],
      ['amount_received', false],
      ['no_date', true],
      ['missing', false],
    ]);
    expect(found[1].text).toContain('€5000.00');
    expect(found[1].text).toContain('€4900.00');
  });
});

describe('rejecting what staff recorded', () => {
  it('opens the letter again and asks the client for nothing', async () => {
    const c = await setup({ lawFirmId: firmId });
    const documentId = await document(c.userId, 'drv_letter');
    const [letter] = await db
      .insert(lawFirmLetters)
      .values({
        lawFirmId: firmId,
        documentId,
        fileName: 'b.pdf',
        fileType: 'application/pdf',
        fileSize: 14,
        fileSha256: `${tag}${Math.random()}`.slice(0, 30),
        s3Key: 'test/b.pdf',
        status: 'resolved',
        ocrStatus: 'done',
        letterType: 'refund_decision',
        matchReason: 'none',
        claimId: c.id,
        nextStepStatus: 'done',
        nextStepAction: 'record_decision',
      } as unknown as typeof lawFirmLetters.$inferInsert)
      .returning();
    const d = await record(c, documentId);
    await PayoutFlowService.rejectUpload(
      c.id,
      d.id,
      'A request for documents',
      caseManager
    );
    const [open] = await db
      .select()
      .from(lawFirmLetters)
      .where(eq(lawFirmLetters.id, letter.id));
    expect(open).toMatchObject({
      nextStepStatus: 'pending',
      nextStepAction: null,
    });
    const tasks = await db
      .select()
      .from(staffTasks)
      .where(and(eq(staffTasks.claimId, c.id), eq(staffTasks.status, 'open')));
    expect(tasks.map((t) => t.type)).toEqual(['drv_letter']);
    // The deadline of a letter that is no decision alerts nobody.
    expect(await alerts(c.id)).toEqual([]);
    const st = await PayoutFlowService.getClientState(c.userId);
    expect(st.decisionRequest).toMatchObject({ open: false, rejectedAt: null });
    expect(st.tasks).toEqual([]);
  });
});

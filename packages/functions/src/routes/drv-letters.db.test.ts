/**
 * The DRV letter queue (migration 0079) against PostgreSQL: letters of
 * every route in one queue, the client's files on the claim and "Upload DRV
 * letter". Handled outside platform: outside-handoffs.db.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { auditLogs, documents, users } from '../drizzle/schema/shared';
import {
  claimCorrespondence,
  claimsTable,
  claimWorkflowStates,
} from '../drizzle/schema/claims';
import {
  clientLetters,
  clientTaskDocuments,
} from '../drizzle/schema/client-updates';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { payoutDecisions } from '../drizzle/schema/payout';
import { payoutTasks } from '../drizzle/schema/payout-emails';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { deps } from '../services/drv-letters/filing';
import { readingDone, uploadForStaff } from '../services/drv-letters/intake';
import { E2eCleanupService } from '../services/e2e-cleanup';
import { ClientUpdatesService } from '../services/client-updates';
import { documentReturned } from '../services/returned-documents';
import { LawFirmService } from '../services/law-firm';
import { PayoutEscrowService } from '../services/payout-flow/escrow';
import { PayoutFlowService } from '../services/payout-flow';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { taskDueDate } from '../utils/staff-tasks';
import { letterWorld } from '../test/letters';

const today = todayBerlin();
const w = letterWorld();
const { call, clientLetter, letterOf, newCase, one, pdf, queue, taskOf } = w;
const has = (page: any, id: string) =>
  page.letters.some((l: { id: string }) => l.id === id);

beforeAll(w.start);
afterAll(w.stop);

describe('one queue for every route', () => {
  it('takes a client’s letter and matches it to the known case', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter, { note: 'From my mailbox' });
    expect(l).toMatchObject({
      channel: 'client_letter',
      status: 'matched',
      claimId: c.id,
      nextStepStatus: 'pending',
      ocrStatus: 'done',
      intakeNote: 'From my mailbox',
    });
    expect(await taskOf(`drv_letter:${l.id}`)).toMatchObject({
      status: 'open',
      claimId: c.id,
      type: 'drv_letter',
    });
    expect(has(await queue('&tab=to_review'), l.id)).toBe(true);
    expect(has(await queue('&tab=needs_matching'), l.id)).toBe(false);
    // Nothing reached the firm.
    expect(
      await one(claimCorrespondence, eq(claimCorrespondence.claimId, c.id))
    ).toBeUndefined();
  });

  it('does not trust a name alone, and shows the client nothing', async () => {
    const c = await newCase();
    await newCase({ lastName: c.lastName });
    const l = await clientLetter(c, `Frau\nMei ${c.lastName}\nIhre Rente`);
    expect(l).toMatchObject({
      status: 'needs_review',
      claimId: null,
      knownClaimId: c.id,
    });
    const file = pdf(`Frau\nMei ${c.lastName}\nIhre Rente`);
    const { letterId } = await uploadForStaff(
      { claimId: c.id, file, receivedDate: today, emailFrom: 'x@example.com' },
      w.ids.case_manager
    );
    expect(
      await one(lawFirmLetters, eq(lawFirmLetters.id, letterId))
    ).toMatchObject({ status: 'needs_review', claimId: null });
    const seen = await ClientUpdatesService.getAccountCase(c.userId);
    expect(JSON.stringify(seen)).not.toContain(file.name);
    // Nor on the history of the claim.
    const states = await db
      .select()
      .from(claimWorkflowStates)
      .where(eq(claimWorkflowStates.claimId, c.id));
    expect(JSON.stringify(states)).not.toContain(letterId);
  });

  it('keeps a contradicting letter unmatched, with its context', async () => {
    const mine = await newCase();
    const other = await newCase();
    const l = await clientLetter(mine, other.letter);
    expect(l).toMatchObject({
      status: 'needs_review',
      claimId: null,
      knownClaimId: mine.id,
      matchReason: 'conflict',
      candidateClaimIds: [other.id],
    });
    expect(await taskOf(`drv_letter:${l.id}`)).toMatchObject({
      status: 'open',
      claimId: mine.id,
      title: 'Confirm the claim of a DRV letter',
    });
    const res = await call(
      'case_manager',
      'POST',
      `/admin/letters/${l.id}/assign`,
      { claimId: other.id }
    );
    expect(res.status).toBe(200);
    expect(await letterOf(l.sourceId)).toMatchObject({
      status: 'resolved',
      claimId: other.id,
    });
  });

  it('keeps a letter that could not be read, and reads it again', async () => {
    const c = await newCase();
    const l = await clientLetter(c, null);
    expect(l).toMatchObject({
      status: 'needs_review',
      ocrStatus: 'failed',
      matchReason: 'ocr_failed',
    });
    expect(has(await queue('&tab=needs_matching'), l.id)).toBe(true);
    w.texts.set(l.fileName, c.letter);
    const path = `/admin/letters/${l.id}`;
    const res = await call('case_manager', 'POST', `${path}/read`);
    expect(res.status).toBe(200);
    expect(res.body.letter).toMatchObject({ id: l.id, status: 'matched' });
    // Handled: a retry must not undo it.
    await call('case_manager', 'POST', `${path}/complete`, {
      action: 'mark_handled',
      note: 'Read',
    });
    const retry = await call('case_manager', 'POST', `${path}/read`);
    expect(retry.status).toBe(409);
    expect((await letterOf(l.sourceId)).nextStepStatus).toBe('done');
    expect((await taskOf(`drv_letter:${l.id}`)).status).toBe('done');
    const uploaded = await one(clientLetters, eq(clientLetters.id, l.sourceId));
    expect(uploaded.reviewedAt).not.toBeNull();
  });

  it('takes the firm’s letter on a case and uses its entry again', async () => {
    const c = await newCase();
    const item = await LawFirmService.addCorrespondence(
      w.firmId(),
      c.id,
      w.ids.firm,
      pdf(c.letter),
      { receivedDate: today }
    );
    await readingDone();
    const l = await letterOf(item.id);
    expect(l).toMatchObject({
      channel: 'firm_case',
      claimId: c.id,
      correspondenceId: item.id,
    });
    expect(
      await db
        .select()
        .from(claimCorrespondence)
        .where(eq(claimCorrespondence.claimId, c.id))
    ).toHaveLength(1);
    // The firm's own list stays its letter upload.
    const list = await call('firm', 'GET', '/law-firm/letters');
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(l.id);
  });

  it('leaves other services alone', async () => {
    const c = await newCase({ caseType: 'bav_cashout' });
    const item = await LawFirmService.addCorrespondence(
      w.firmId(),
      c.id,
      w.ids.firm,
      pdf(c.letter),
      {}
    );
    await readingDone();
    expect(await letterOf(item.id)).toBeUndefined();
  });

  it('counts, searches and pages on the server', async () => {
    const c = await newCase();
    for (let i = 0; i < 3; i++) await clientLetter(c, c.letter);
    const q = `&q=${c.lastName}`;
    const first = await queue(`${q}&tab=pending`);
    expect(first.total).toBe(3);
    const small = await call(
      'case_manager',
      'GET',
      `/admin/letters/queue?tab=pending&pageSize=2&page=2${q}`
    );
    expect(small.body).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect(small.body.letters).toHaveLength(1);
    const { counts } = first;
    expect(counts.pending).toBe(counts.needs_matching + counts.to_review);
    const badge = await call('case_manager', 'GET', '/admin/letters/count');
    expect(badge.body.attention).toBe(counts.pending);
  });

  it('is closed for the caller and the client', async () => {
    for (const who of ['caller', 'client'] as const)
      expect((await call(who, 'GET', '/admin/letters/queue')).status).toBe(403);
  });
});

describe('the client’s copy of the decision', () => {
  it('is one piece of work, done on the claim', async () => {
    const c = await newCase();
    const { decisionId } = await PayoutEscrowService.clientUploadDecision(
      c.userId,
      [pdf(c.letter)]
    );
    await readingDone();
    const l = await letterOf(decisionId);
    expect(l).toMatchObject({
      channel: 'client_decision',
      claimId: c.id,
      nextStepStatus: 'pending',
    });
    expect(await taskOf(`drv_letter:${l.id}`)).toBeUndefined();
    const alert = await one(
      payoutTasks,
      and(
        eq(payoutTasks.claimId, c.id),
        eq(payoutTasks.kind, 'decision_upload')
      )
    );
    expect(await taskOf(`payout_task:${alert.id}`)).toMatchObject({
      status: 'open',
    });
    for (const [path, body] of [
      ['complete', { action: 'mark_handled', note: 'x' }],
      ['outside', w.handoff()],
    ] as const) {
      const res = await call(
        'case_manager',
        'POST',
        `/admin/letters/${l.id}/${path}`,
        body
      );
      expect(res.status, path).toBe(409);
    }
    await PayoutFlowService.rejectUpload(c.id, decisionId, 'Not the decision', {
      id: w.ids.manager,
    } as never);
    expect(await letterOf(decisionId)).toMatchObject({
      nextStepStatus: 'done',
      handledNote: 'Upload rejected on the claim',
    });
    const d = await one(payoutDecisions, eq(payoutDecisions.id, decisionId));
    expect(d.publishedAt).toBeNull();
  });
});

describe('a decision published by staff', () => {
  // The storage gives back what was uploaded: here, by the file's name.
  let fake: typeof deps.download;
  beforeAll(() => {
    fake = deps.download;
    deps.download = async (key) => {
      const doc = await one(documents, eq(documents.s3Key, key));
      return Buffer.from(doc.fileName);
    };
  });
  afterAll(() => {
    deps.download = fake;
  });

  const uploaded = async (c: { userId: string }, file: File) => {
    const { decisionId } = await PayoutEscrowService.clientUploadDecision(
      c.userId,
      [file]
    );
    await readingDone();
    return decisionId;
  };
  const publish = (claimId: string, file: File, decisionDate?: string) =>
    PayoutFlowService.recordDecision(
      claimId,
      {
        file,
        receivedAt: today,
        decisionDate,
        refundAmountEur: 1000,
        runExtraction: false,
        confirmRefundDecision: true,
      },
      { id: w.ids.manager }
    );
  const alertOf = (decisionId: string) =>
    one(
      payoutTasks,
      eq(payoutTasks.dedupeKey, `decision_upload:${decisionId}`)
    );
  const logOf = (claimId: string) =>
    one(
      auditLogs,
      and(
        eq(auditLogs.resourceId, claimId),
        eq(auditLogs.action, 'decision_copy_closed')
      )
    );

  it('closes the client’s copy when it is the same file', async () => {
    const c = await newCase();
    const file = pdf(c.letter);
    const decisionId = await uploaded(c, file);
    await publish(c.id, file);
    expect(await letterOf(decisionId)).toMatchObject({
      nextStepStatus: 'done',
      handledNote: 'Duplicate of the decision published on the claim',
    });
    expect((await alertOf(decisionId)).status).toBe('done');
    expect((await logOf(c.id)).details).toMatchObject({ how: 'same_letter' });
    // The upload is not called rejected, and the next one is not blocked.
    const d = await one(payoutDecisions, eq(payoutDecisions.id, decisionId));
    expect(d.source).toBe('client_upload');
    expect(await PayoutFlowService.pendingClientUpload(c.id)).toBeNull();
  });

  it('closes a copy with the same date and Aktenzeichen', async () => {
    const c = await newCase();
    const decisionId = await uploaded(c, pdf(c.letter));
    // The firm's scan of the same letter is another file.
    const scan = pdf(c.letter);
    const { letterId } = await uploadForStaff(
      { claimId: c.id, file: scan, receivedDate: today, emailFrom: 'x' },
      w.ids.case_manager
    );
    await db
      .update(lawFirmLetters)
      .set({
        extracted: {
          vsnr: [],
          az: ['06303-26'],
          name: null,
          letterDate: '2026-12-01',
        },
        fileSha256: createHash('sha256').update(scan.name).digest('hex'),
      })
      .where(eq(lawFirmLetters.id, letterId));
    await db
      .update(lawFirmLetters)
      .set({
        extracted: {
          vsnr: [],
          az: ['06303 / 26'],
          name: null,
          letterDate: '2026-12-01',
        },
      })
      .where(eq(lawFirmLetters.sourceId, decisionId));
    await publish(c.id, scan, '2026-12-01');
    expect((await letterOf(decisionId)).nextStepStatus).toBe('done');
  });

  it('leaves CompanyPension uploads as they were: no queue there', async () => {
    const c = await newCase();
    await db
      .update(claimsTable)
      .set({ caseType: 'bav_cashout' })
      .where(eq(claimsTable.id, c.id));
    const decisionId = await uploaded(c, pdf(c.letter));
    expect(await letterOf(decisionId)).toBeUndefined();
    await publish(c.id, pdf(c.letter));
    expect((await alertOf(decisionId)).status).toBe('done');
    expect(await PayoutFlowService.pendingClientUpload(c.id)).toBeNull();
  });

  it('leaves any other copy to staff, who close it with one click', async () => {
    const c = await newCase();
    const decisionId = await uploaded(c, pdf(c.letter));
    const l = await letterOf(decisionId);
    const path = `/admin/letters/${l.id}`;
    const close = (who: 'case_manager' | 'caller') =>
      call(who, 'POST', `${path}/duplicate`);
    expect((await close('case_manager')).status).toBe(409);
    await publish(c.id, pdf(c.letter));

    expect((await letterOf(decisionId)).nextStepStatus).toBe('pending');
    expect((await alertOf(decisionId)).status).toBe('open');
    const alert = await alertOf(decisionId);
    expect((await taskOf(`payout_task:${alert.id}`)).status).toBe('open');
    expect((await PayoutFlowService.pendingClientUpload(c.id))?.id).toBe(
      decisionId
    );
    const review = await queue('&tab=to_review');
    expect(
      review.letters.find((x: { id: string }) => x.id === l.id)
        .decisionPublishedAt
    ).toBeTruthy();

    expect((await close('caller')).status).toBe(403);
    const done = await close('case_manager');
    expect(done.status).toBe(200);
    expect(done.body.letter).toMatchObject({
      nextStepStatus: 'done',
      decisionPublishedAt: null,
    });
    expect((await taskOf(`payout_task:${alert.id}`)).status).toBe('done');
    expect(await logOf(c.id)).toMatchObject({
      userId: w.ids.case_manager,
      details: { how: 'staff', decisionId },
    });
    expect(await PayoutFlowService.pendingClientUpload(c.id)).toBeNull();
    expect((await close('case_manager')).status).toBe(409);
  });
});

describe('letters from before the queue', () => {
  it('include a firm’s letter that missed the queue, once', async () => {
    const add = async () => {
      const c = await newCase();
      const item = await LawFirmService.addCorrespondence(
        w.firmId(),
        c.id,
        w.ids.firm,
        pdf(c.letter),
        { receivedDate: today }
      );
      await readingDone();
      const l = await letterOf(item.id);
      await db.delete(staffTasks).where(eq(staffTasks.sourceId, l.id));
      await db.delete(lawFirmLetters).where(eq(lawFirmLetters.id, l.id));
      return { c, item };
    };
    const missed = await add();
    const old = await add();
    await db
      .update(claimCorrespondence)
      .set({ createdAt: new Date('2026-01-05') })
      .where(eq(claimCorrespondence.id, old.item.id));
    const path = '/admin/letters/transfer';
    expect((await call('manager', 'POST', path)).body.moved).toBe(1);
    expect(await letterOf(missed.item.id)).toMatchObject({
      channel: 'firm_case',
      knownClaimId: missed.c.id,
      correspondenceId: missed.item.id,
    });
    expect(await letterOf(old.item.id)).toBeUndefined();
    expect((await call('manager', 'POST', path)).body.moved).toBe(0);
  });

  it('come in once, when a manager starts it', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    // As it was before: the upload only.
    await db.delete(staffTasks).where(eq(staffTasks.sourceId, l.id));
    await db.delete(lawFirmLetters).where(eq(lawFirmLetters.id, l.id));
    const path = '/admin/letters/transfer';
    expect((await call('case_manager', 'GET', path)).body.waiting).toBe(1);
    expect((await call('case_manager', 'POST', path)).status).toBe(403);
    const run = await call('manager', 'POST', path);
    expect(run.body).toMatchObject({ moved: 1, failed: 0, left: 0 });
    expect(await letterOf(l.sourceId)).toMatchObject({
      channel: 'client_letter',
      knownClaimId: c.id,
      claimId: c.id,
    });
    expect((await call('manager', 'POST', path)).body.moved).toBe(0);
  });
});

describe('Upload DRV letter', () => {
  const send = (
    claimId: string,
    file: File,
    over: Record<string, string> = {}
  ) => {
    const form = new FormData();
    form.append('file', file as unknown as Blob);
    for (const [k, v] of Object.entries({
      receivedDate: today,
      emailFrom: 'office@example.com',
      note: '',
      ...over,
    }))
      form.append(k, v);
    return call(
      'case_manager',
      'POST',
      `/admin/claims/${claimId}/drv-letters`,
      form
    );
  };

  it('keeps origin, uploader and receipt date, and is not taken twice', async () => {
    const c = await newCase();
    const received = addDaysIso(today, -6);
    const file = pdf(c.letter);
    const res = await send(c.id, file, { receivedDate: received });
    expect(res.status).toBe(200);
    expect(res.body.letter).toMatchObject({
      channel: 'staff_email',
      status: 'matched',
      emailFrom: 'office@example.com',
      receivedDate: received,
    });
    expect(res.body.letter.uploadedBy).toContain('case_manager');
    // The clock runs from the receipt, not from the upload.
    const task = await taskOf(`drv_letter:${res.body.letter.id}`);
    expect(task.dueDate).toBe(taskDueDate('drv_letter', received, new Set()));
    const again = await send(c.id, file, { receivedDate: received });
    expect(again.body).toMatchObject({
      duplicate: true,
      letter: { id: res.body.letter.id },
    });
    // Not in the client's account.
    const doc = await one(documents, eq(documents.fileName, file.name));
    expect(doc.userId).toBe(w.ids.case_manager);
    const files = await call(
      'case_manager',
      'GET',
      `/admin/claims/${c.id}/client-files`
    );
    expect(files.body.files).toHaveLength(1);
    expect(files.body.files[0]).toMatchObject({ kind: 'email_letter' });
  });

  it('makes one letter of two clicks', async () => {
    const c = await newCase();
    const file = pdf(c.letter);
    const upload = () =>
      uploadForStaff(
        {
          claimId: c.id,
          file,
          receivedDate: today,
          emailFrom: 'x@example.com',
        },
        w.ids.case_manager
      );
    const both = await Promise.all([upload(), upload()]);
    expect(both.map((r) => r.duplicate).sort()).toEqual([false, true]);
    expect(both[0].letterId).toBe(both[1].letterId);
    const docs = await db
      .select()
      .from(documents)
      .where(eq(documents.fileName, file.name));
    expect(docs).toHaveLength(1);
  });

  it('refuses incomplete, future and unsuitable uploads', async () => {
    const c = await newCase();
    for (const res of [
      await send(c.id, pdf(c.letter), { receivedDate: addDaysIso(today, 1) }),
      await send(c.id, pdf(c.letter), { receivedDate: '' }),
      await send(c.id, pdf(c.letter), { emailFrom: ' ' }),
      await send(c.id, new File(['x'], 'x.txt', { type: 'text/plain' })),
    ])
      expect(res.status).toBe(400);
    const bav = await newCase({ caseType: 'bav_cashout' });
    const draft = await newCase({ status: 'draft' });
    for (const x of [bav, draft])
      expect((await send(x.id, pdf(x.letter))).status).toBe(409);
  });
});

describe('what the client uploads', () => {
  const list = async (claimId: string) =>
    (await call('case_manager', 'GET', `/admin/claims/${claimId}/client-files`))
      .body.files;

  it('shows a document for a request, with a task until it is checked', async () => {
    const c = await newCase();
    const request = {
      id: randomUUID(),
      title: 'Passport copy',
      createdAt: new Date().toISOString(),
    };
    await db.execute(
      sql`update claims.claims set open_customer_task = ${JSON.stringify(request)}::text::jsonb where id = ${c.id}`
    );
    const key = `returned_document:${request.id}`;
    const upload = () =>
      ClientUpdatesService.uploadTaskDocument(c.userId, request.id, pdf(null));
    await upload();
    expect(await taskOf(key)).toMatchObject({
      status: 'open',
      claimId: c.id,
      dueDate: taskDueDate('returned_document', today, new Set()),
    });
    const [file] = await list(c.id);
    expect(file).toMatchObject({
      kind: 'requested_document',
      correction: false,
      reviewedAt: null,
    });
    const at = (claimId: string) =>
      `/admin/claims/${claimId}/client-files/${file.id}`;
    const open = (who: 'case_manager' | 'caller' | 'client', claimId: string) =>
      call(who, 'GET', `${at(claimId)}/download`);
    expect((await open('case_manager', c.id)).status).toBe(200);
    // Not through another claim.
    const other = await newCase();
    expect((await open('case_manager', other.id)).status).toBe(404);
    for (const who of ['client', 'caller'] as const)
      expect((await open(who, c.id)).status, who).toBe(403);

    const checked = await call('case_manager', 'POST', `${at(c.id)}/reviewed`);
    expect(checked.status).toBe(200);
    expect((await taskOf(key)).status).toBe('done');
    // Another file for the same request: the task opens again.
    await upload();
    expect((await taskOf(key)).status).toBe('open');
    const rows: { reviewedAt: Date | null }[] = await db
      .select()
      .from(clientTaskDocuments)
      .where(eq(clientTaskDocuments.claimId, c.id));
    expect(rows.filter((r) => r.reviewedAt)).toHaveLength(1);
    // Only the files that were sent on count as checked.
    await upload();
    const unchecked = async () =>
      (await list(c.id)).filter((f: any) => !f.reviewedAt);
    const [sent, left] = await unchecked();
    await ClientUpdatesService.logContact(
      c.id,
      {
        contactDate: today,
        channel: 'written',
        type: 'documents_forwarded',
        outcome: 'Sent on',
        forwardedFileIds: [sent.id],
      },
      { id: w.ids.case_manager, email: 'cm@example.com' }
    );
    expect((await unchecked()).map((f: any) => f.id)).toEqual([left.id]);
    expect((await taskOf(key)).status).toBe('open');
    await call(
      'case_manager',
      'POST',
      `/admin/claims/${c.id}/client-files/${left.id}/reviewed`
    );
    expect((await taskOf(key)).status).toBe('done');
  });

  const askFor = async (claimId: string) => {
    const request = { id: randomUUID(), title: 'x', createdAt: today };
    await db.execute(
      sql`update claims.claims set open_customer_task = ${JSON.stringify(request)}::text::jsonb where id = ${claimId}`
    );
    return request.id;
  };

  it('is stored before the migrations ran', async () => {
    const c = await newCase();
    const requestId = await askFor(c.id);
    await db.execute(
      sql`alter table claims.client_task_documents rename column reviewed_at to reviewed_at_later`
    );
    await db.execute(
      sql`alter table claims.client_task_documents rename column reviewed_by to reviewed_by_later`
    );
    try {
      const { documentId } = await ClientUpdatesService.uploadTaskDocument(
        c.userId,
        requestId,
        pdf(null)
      );
      const stored = await db.execute(
        sql`select document_id from claims.client_task_documents where claim_id = ${c.id}`
      );
      expect(JSON.stringify(stored)).toContain(documentId);
      expect(await ClientUpdatesService.getAccountCase(c.userId)).toBeTruthy();
    } finally {
      await db.execute(
        sql`alter table claims.client_task_documents rename column reviewed_at_later to reviewed_at`
      );
      await db.execute(
        sql`alter table claims.client_task_documents rename column reviewed_by_later to reviewed_by`
      );
    }
    // Its task comes with the catch-up.
    const { StaffTaskSources } = await import('../services/staff-tasks');
    await StaffTaskSources.backfill(false, w.ids.manager);
    expect((await taskOf(`returned_document:${requestId}`))?.status).toBe(
      'open'
    );
  });

  it('opens one task per upload, and none next to the request’s own', async () => {
    const c = await newCase();
    const upload = async (requestId: string) => {
      const file = pdf(null);
      const [doc] = await db
        .insert(documents)
        .values({
          userId: c.userId,
          fileName: file.name,
          fileType: file.type,
          fileSize: file.size,
          s3Key: `test/${file.name}`,
          documentType: 'task_document',
          status: 'completed',
        })
        .returning();
      return {
        claimId: c.id,
        requestId,
        documentId: doc.id,
        uploadedBy: c.userId,
      };
    };
    const first = await upload(randomUUID());
    await documentReturned(db, first);
    const [file] = await list(c.id);
    await call(
      'case_manager',
      'POST',
      `/admin/claims/${c.id}/client-files/${file.id}/reviewed`
    );
    // The same upload again: still one row, still checked.
    await documentReturned(db, first);
    expect(await list(c.id)).toHaveLength(1);
    expect((await taskOf(`returned_document:${first.requestId}`)).status).toBe(
      'done'
    );
    const other = await upload(randomUUID());
    await db.insert(staffTasks).values({
      claimId: c.id,
      type: 'correction_review',
      title: 'Check what the client sent',
      status: 'open',
      dueDate: today,
      receivedAt: new Date(),
      sourceType: 'client_task',
      sourceId: other.requestId,
      dedupeKey: `correction_review:${other.requestId}`,
    } as never);
    await documentReturned(db, other);
    expect(await list(c.id)).toHaveLength(2);
    expect(
      await taskOf(`returned_document:${other.requestId}`)
    ).toBeUndefined();
  });

  it('is found by the catch-up of staff tasks', async () => {
    const { StaffTaskSources } = await import('../services/staff-tasks');
    const c = await newCase();
    const request = { id: randomUUID(), title: 'x', createdAt: today };
    await db.execute(
      sql`update claims.claims set open_customer_task = ${JSON.stringify(request)}::text::jsonb where id = ${c.id}`
    );
    await ClientUpdatesService.uploadTaskDocument(
      c.userId,
      request.id,
      pdf(null)
    );
    const key = `returned_document:${request.id}`;
    await db.delete(staffTasks).where(eq(staffTasks.dedupeKey, key));
    await StaffTaskSources.backfill(false, w.ids.manager);
    expect((await taskOf(key))?.status).toBe('open');
  });

  it('sends a letter that is in the queue there', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    const [file] = await list(c.id);
    expect(file).toMatchObject({
      kind: 'letter',
      letter: { id: l.id, open: true },
    });
    const res = await call(
      'case_manager',
      'POST',
      `/admin/claims/${c.id}/client-files/${file.id}/reviewed`
    );
    expect(res.status).toBe(409);
  });
});

it('the clean-up of test accounts takes the letters staff uploaded', async () => {
  const c = await newCase();
  const email = `queue-clean-${w.tag}@e2e.test`;
  await db.update(users).set({ email }).where(eq(users.id, c.userId));
  await clientLetter(c, c.letter);
  const file = pdf(c.letter);
  const { letterId } = await uploadForStaff(
    { claimId: c.id, file, receivedDate: today, emailFrom: 'x@example.com' },
    w.ids.case_manager
  );
  const result = await E2eCleanupService.cleanup({ emails: [email] });
  expect(result).toMatchObject({ users: 1, lawFirmLetters: 2 });
  expect(await one(lawFirmLetters, eq(lawFirmLetters.id, letterId))).toBe(
    undefined
  );
  expect(await one(documents, eq(documents.fileName, file.name))).toBe(
    undefined
  );
});

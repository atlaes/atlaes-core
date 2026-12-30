/**
 * The DRV letter queue (migration 0079) against PostgreSQL: letters of
 * every route in one queue, the client's files on the claim and "Upload DRV
 * letter". Handled outside platform: outside-handoffs.db.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { documents, users } from '../drizzle/schema/shared';
import { claimCorrespondence, claimsTable } from '../drizzle/schema/claims';
import {
  clientLetters,
  clientTaskDocuments,
} from '../drizzle/schema/client-updates';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { payoutDecisions } from '../drizzle/schema/payout';
import { payoutTasks } from '../drizzle/schema/payout-emails';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { readingDone, uploadForStaff } from '../services/drv-letters/intake';
import { E2eCleanupService } from '../services/e2e-cleanup';
import { ClientUpdatesService } from '../services/client-updates';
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

describe('letters from before the queue', () => {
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
    // Sending them on to the pension office ends the check.
    await ClientUpdatesService.logContact(
      c.id,
      {
        contactDate: today,
        channel: 'written',
        type: 'documents_forwarded',
        outcome: 'Sent on',
      },
      { id: w.ids.case_manager, email: 'cm@example.com' }
    );
    expect((await taskOf(key)).status).toBe('done');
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

/**
 * Order first, then identity (to-do 42), uploads the automatic check could
 * not confirm (49) and the lead reminder that stops with the order (40),
 * against PostgreSQL. E-mails and the hand-over are stubbed.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import {
  auditLogs,
  documents,
  signatures,
  users,
} from '../drizzle/schema/shared';
import { leads } from '../drizzle/schema/leads';
import { refundOrders } from '../drizzle/schema/refund-orders';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import claimsRouter from '../routes/claims';
import * as s3 from '../utils/s3';
import * as mail from './email';
import * as leadMail from './leads/emails/send';
import { ClaimReviewService } from './claim-review';
import { passChecks } from '../test/review-checks';
import { ClaimsApplicationService } from './claims-application';
import { LawFirmService } from './law-firm';
import { openRequest } from './client-requests';
import { uploadForRequest } from './client-requests/client';
import { ClientUpdatesService } from './client-updates';
import { getOrder, personHasOrdered } from './orders';
import { verifyUpload } from './unchecked-uploads';
import { processDueReminders } from './leads';
import { ClientDetailsService } from './client-details-admin';
import { setEligibilityLeadStatus } from './leads/gpr-eligibility';
import { StaffTaskSources } from './staff-tasks/sources';
import { ContractWithdrawalService } from './contract-withdrawal';
import {
  listEligibilityLeads,
  leadListQuerySchema,
} from './leads/eligibility-list';

const tag = Math.random().toString(36).slice(2, 8);
const userIds: string[] = [];
const leadIds: string[] = [];
const TERMS = { version: '2026-12-17', ip: '203.0.113.7' };
let opsMail: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  opsMail = vi
    .spyOn(mail, 'sendOpsClaimAttentionEmail')
    .mockResolvedValue(true as never);
  vi.spyOn(mail, 'sendOpsLawFirmActivityEmail').mockResolvedValue(
    true as never
  );
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await db.delete(claimsTable).where(inArray(claimsTable.userId, userIds));
  await db.delete(leads).where(inArray(leads.id, leadIds));
  await db.delete(documents).where(inArray(documents.userId, userIds));
  await db.delete(signatures).where(inArray(signatures.userId, userIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

async function newUser(role: 'user' | 'admin' = 'user') {
  const email = `order-${tag}-${userIds.length}@example.com`;
  const [u] = await db
    .insert(users)
    .values({ email, emailVerified: true, authProvider: 'magic_link', role })
    .returning();
  userIds.push(u.id);
  return { id: u.id as string, email };
}

/** Every field of a made-up passport was read. */
const PASSPORT_READ = {
  firstName: 'Juan',
  lastName: 'Specimen',
  dateOfBirth: '1985-11-03',
  gender: 'male',
  placeOfBirth: 'Sample City',
  nationality: 'PHL',
  passportNumber: 'P0000000A',
  passportIssueDate: '2020-01-01',
  passportExpiryDate: '2030-01-01',
};

async function upload(
  userId: string,
  claimId: string,
  role: string,
  fields: Record<string, unknown> = {}
): Promise<string> {
  const [doc] = await db
    .insert(documents)
    .values({
      userId,
      fileName: `${role}.pdf`,
      fileType: 'application/pdf',
      fileSize: 10,
      s3Key: `documents/${userId}/${role}.pdf`,
      documentType: role,
      status: 'completed',
      ocrData: PASSPORT_READ,
      ...fields,
    })
    .returning();
  await ClaimsApplicationService.addDocument(
    claimId,
    userId,
    doc.id,
    role as never
  );
  return doc.id;
}

const STEPS = [
  'claimType',
  'passportUpload',
  'currentAddress',
  'lastAddressInGermany',
  'bankDetails',
  'signDocuments',
  'reviewInformation',
  'finalConfirmation',
] as const;

/** Everything up to "Confirm your order"; no certified A1002. */
async function readyToOrder(passport: Record<string, unknown> = {}) {
  const user = await newUser();
  const { id: claimId } = await ClaimsApplicationService.createClaim(
    user.id,
    undefined,
    'drv_refund'
  );
  await ClaimsApplicationService.updateClaim(claimId, user.id, {
    claimType: 'own_refund',
    firstName: 'Juan',
    lastName: 'Specimen',
    dateOfBirth: '1985-11-03',
    gender: 'male',
    placeOfBirth: 'Sample City',
    nationality: 'PHL',
    passportNumber: 'P0000000A',
    currentAddressLine1: '1 Specimen Street',
    currentCity: 'Sample City',
    currentCountry: 'PH',
    germanStreet: 'Musterstraße 1',
    germanCity: 'Berlin',
    moveOutDate: '2024-07-15',
    germanContributionMonths: 38,
    bankDetailsDeferred: true,
    confirmationAccuracyAccepted: true,
    confirmationAuthorizationAccepted: true,
  } as never);
  const passportId = await upload(user.id, claimId, 'passport', passport);
  for (const step of STEPS)
    await ClaimsApplicationService.markStepComplete(claimId, user.id, step);
  const [sig] = await db
    .insert(signatures)
    .values({
      userId: user.id,
      signatureData: 'data:image/png;base64,iVBORw0KGgo=',
    })
    .returning();
  await ClaimsApplicationService.attachSignature(claimId, user.id, sig.id);
  return { user, claimId, passportId };
}

const order = (c: { user: { id: string }; claimId: string }, early = false) =>
  ClaimsApplicationService.submitClaim(c.claimId, c.user.id, TERMS, {
    earlyStart: early,
  });
const row = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];
const openTasks = async (claimId: string, type: string) =>
  db
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claimId),
        eq(staffTasks.type, type),
        eq(staffTasks.status, 'open')
      )
    );

it('the order comes first; the certified A1002 starts the check', async () => {
  const c = await readyToOrder();
  expect(await getOrder(c.claimId)).toBeNull();
  expect(await personHasOrdered({ userId: c.user.id })).toBe(false);

  const claim = await order(c, true);
  expect(claim).toMatchObject({ status: 'submitted', reviewStatus: null });
  expect(await getOrder(c.claimId)).toMatchObject({
    userId: c.user.id,
    termsVersion: TERMS.version,
    termsAcceptedIp: TERMS.ip,
    earlyStart: true,
    source: 'client',
  });
  expect(await personHasOrdered({ userId: c.user.id })).toBe(true);
  expect(await personHasOrdered({ email: c.user.email.toUpperCase() })).toBe(
    true
  );

  // Nothing to check yet: no task, no mail, no release.
  expect(await openTasks(c.claimId, 'application_review')).toHaveLength(0);
  expect(opsMail).not.toHaveBeenCalled();
  const waiting = await ClaimReviewService.getState(c.claimId);
  expect(waiting.papersMissing.map((p) => p.role)).toEqual([
    'certified_id_form',
  ]);
  expect(waiting.release.block).toBe('papers_missing');
  await expect(
    ClaimReviewService.approve(c.claimId, c.user.id)
  ).rejects.toThrow(/still missing/);
  await expect(
    LawFirmService.releaseToFirm(c.claimId, c.user.id)
  ).rejects.toThrow(/A1002/);
  expect(await ClientUpdatesService.getAccountCase(c.user.id)).toMatchObject({
    identityStep: true,
    preparingNote:
      'Your online application is complete. Before your claim can be filed, your identity must be confirmed.',
  });

  await upload(c.user.id, c.claimId, 'certified_id_form');
  const after = await row(c.claimId);
  expect(after.reviewStatus).toBe('pending');
  expect((after.completedSteps as any).identityConfirmationForm).toBe(true);
  expect((after.completedSteps as any).passportUpload).toBe(true);
  expect(await openTasks(c.claimId, 'application_review')).toHaveLength(1);
  expect((await ClientUpdatesService.getAccountCase(c.user.id))!).toMatchObject(
    { identityStep: false }
  );
  await passChecks(c.claimId, c.user.id);
  expect(await ClaimReviewService.approve(c.claimId, c.user.id)).toEqual({
    released: false,
    // Approved; the pack still lacks data nobody entered here.
    block: 'pack_data_missing',
  });
});

it('after the order only the identity step is open, and the form once', async () => {
  const c = await readyToOrder();
  await order(c);
  const saved = await ClaimsApplicationService.updateClaim(
    c.claimId,
    c.user.id,
    { identityCertifyingAuthority: 'notary_public' }
  );
  expect(saved?.identityCertifyingAuthority).toBe('notary_public');
  await expect(
    ClaimsApplicationService.updateClaim(c.claimId, c.user.id, {
      firstName: 'Other',
      identityCertifyingAuthority: 'notary_public',
    })
  ).rejects.toThrow('Cannot update a submitted claim');
  await expect(upload(c.user.id, c.claimId, 'passport')).rejects.toThrow(
    'Cannot update a submitted claim'
  );
  await upload(c.user.id, c.claimId, 'certified_id_form');
  await expect(
    upload(c.user.id, c.claimId, 'certified_id_form')
  ).rejects.toThrow('Cannot update a submitted claim');
});

it('a retry and a double click give back the same order', async () => {
  const c = await readyToOrder();
  const both = await Promise.all([order(c, true), order(c, false)]);
  expect(both.map((x) => x.status)).toEqual(['submitted', 'submitted']);
  const first = await getOrder(c.claimId);
  await order(c, !first!.earlyStart);
  const rows = await db
    .select()
    .from(refundOrders)
    .where(eq(refundOrders.claimId, c.claimId));
  expect(rows).toEqual([first]);
  const audits = await db
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resourceId, c.claimId),
        eq(auditLogs.action, 'claim_submitted')
      )
    );
  expect(audits).toHaveLength(1);
});

it('no order without the Service Terms', async () => {
  const c = await readyToOrder();
  await expect(
    ClaimsApplicationService.submitClaim(c.claimId, c.user.id)
  ).rejects.toThrow(/Service Terms/);
  expect((await row(c.claimId)).status).toBe('draft');
  expect(await getOrder(c.claimId)).toBeNull();
});

it('an old draft still needs the certified form before the submission', async () => {
  const c = await readyToOrder();
  await db
    .update(claimsTable)
    .set({ orderFlow: null })
    .where(eq(claimsTable.id, c.claimId));
  await expect(order(c)).rejects.toThrow(/Certified identity form/);
  await upload(c.user.id, c.claimId, 'certified_id_form');
  await ClaimsApplicationService.markStepComplete(
    c.claimId,
    c.user.id,
    'identityConfirmationForm'
  );
  expect((await order(c)).reviewStatus).toBe('pending');
  expect(await getOrder(c.claimId)).not.toBeNull();
});

const asClient = (user: { id: string; email: string }) => {
  const app = new Hono().route('/claims', claimsRouter);
  const token = AuthService.generateTokens({
    userId: user.id,
    email: user.email,
    emailVerified: true,
    role: 'user',
  }).accessToken;
  return (path: string, body?: unknown) =>
    app.request(`/claims${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
};
const pdf = (name: string) =>
  new File(['%PDF-1.4'], name, { type: 'application/pdf' });

it('the identity step is done whoever adds the form', async () => {
  vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined as never);
  const admin = await newUser('admin');
  const claimSeenBy = async (c: { user: any; claimId: string }) => {
    const res = await asClient(c.user)(`/${c.claimId}`);
    return ((await res.json()) as any).claim;
  };

  // Staff: "Replace a document".
  const a = await readyToOrder();
  await order(a);
  expect(await claimSeenBy(a)).toMatchObject({ identityStep: true });
  await ClaimReviewService.replaceDocument(
    a.claimId,
    admin.id,
    pdf('a1002.pdf'),
    'certified_id_form'
  );
  const seenA = await claimSeenBy(a);
  expect(seenA.identityStep).toBe(false);
  expect(seenA.completedSteps.identityConfirmationForm).toBe(true);
  expect(await openTasks(a.claimId, 'application_review')).toHaveLength(1);

  // A correction request.
  const b = await readyToOrder();
  await order(b);
  const { request } = await db.transaction((tx: any) =>
    openRequest(
      tx,
      {
        claimId: b.claimId,
        kind: 'correction',
        text: 'Please upload your certificate',
        documentRole: 'certified_id_form',
      },
      { actorId: admin.id }
    )
  );
  await uploadForRequest(b.user.id, request.id, pdf('a1002.pdf'));
  const seenB = await claimSeenBy(b);
  expect(seenB.identityStep).toBe(false);
  expect(seenB.completedSteps.identityConfirmationForm).toBe(true);

  // Ticked before the order, but the form is not on the claim.
  const d = await readyToOrder();
  await ClaimsApplicationService.markStepComplete(
    d.claimId,
    d.user.id,
    'identityConfirmationForm'
  );
  await order(d);
  expect((await claimSeenBy(d)).identityStep).toBe(true);
});

it('no submission date while the certified form is missing', async () => {
  const c = await readyToOrder();
  await order(c);
  const actor = { id: c.user.id, email: 'staff@example.com' };
  const record = () =>
    ClientUpdatesService.recordSubmission(
      c.claimId,
      { date: '2026-12-01' },
      actor
    );
  await expect(record()).rejects.toThrow(
    /Invalid submission date: the certified A1002/
  );
  await expect(
    ClientUpdatesService.updateCaseFields(
      c.claimId,
      { submissionDate: '2026-12-01' },
      actor
    )
  ).rejects.toThrow(/Invalid submission date: the certified A1002/);
  expect(await ClientUpdatesService.getAccountCase(c.user.id)).toMatchObject({
    submissionDate: null,
    identityStep: true,
  });
  await upload(c.user.id, c.claimId, 'certified_id_form');
  await record();
  expect(await ClientUpdatesService.getAccountCase(c.user.id)).toMatchObject({
    submissionDate: '2026-12-01',
  });
});

it('a partly read passport is flagged for the manual check', async () => {
  const c = await readyToOrder({
    ocrData: { ...PASSPORT_READ, passportNumber: '', placeOfBirth: '' },
  });
  await order(c);
  expect(
    (await ClaimReviewService.getState(c.claimId)).uncheckedUploads
  ).toMatchObject([
    { documentId: c.passportId, reason: expect.stringMatching(/every field/) },
  ]);
  expect(await openTasks(c.claimId, 'upload_check')).toHaveLength(1);
  const whole = await readyToOrder();
  await order(whole);
  expect(await openTasks(whole.claimId, 'upload_check')).toHaveLength(0);
});

it('an order counts for every address the account has had', async () => {
  const send = vi.spyOn(leadMail, 'sendLeadMail').mockResolvedValue(true);
  const c = await readyToOrder();
  const admin = await newUser('admin');
  const first = c.user.email;
  const add = async (email: string) => {
    const [l] = await db
      .insert(leads)
      .values({
        type: 'gpr-elig-reminder',
        email,
        reminderOptIn: true,
        fileFrom: '2027-04-01',
        reminderDueOn: '2027-02-01',
      } as never)
      .returning();
    leadIds.push(l.id);
    return l.id as string;
  };
  const lead = async (id: string) =>
    (await db.select().from(leads).where(eq(leads.id, id)))[0];
  const early = await add(first);
  const change = (email: string) =>
    ClientDetailsService.update(c.claimId, admin.id, { email } as never);
  const middle = `middle-${tag}@example.com`;
  await change(middle);
  await change(`last-${tag}@example.com`);
  // Linked with the change, before the order.
  expect((await lead(early)).userId).toBe(c.user.id);
  // Not linked: found by the former address alone.
  const late = await add(first);
  expect(await personHasOrdered({ email: middle })).toBe(false);
  await order(c);
  expect((await lead(early)).reminderStoppedAt).not.toBeNull();
  expect((await lead(late)).reminderStoppedAt).not.toBeNull();
  for (const email of [first, middle.toUpperCase(), `last-${tag}@example.com`])
    expect(await personHasOrdered({ email })).toBe(true);

  // Someone else signs in with the former address by now: their reminder.
  const [other] = await db
    .insert(users)
    .values({ email: middle, emailVerified: true, authProvider: 'magic_link' })
    .returning();
  userIds.push(other.id);
  expect(await personHasOrdered({ email: middle })).toBe(false);
  expect(await personHasOrdered({ email: first })).toBe(true);

  const again = await add(first);
  await processDueReminders(new Date('2027-02-01T08:00:00Z'));
  expect((await lead(again)).reminderSentAt).toBeNull();
  expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ to: first }));
});

it('the routes: early start is stored, the download is recorded after the order', async () => {
  const c = await readyToOrder();
  const app = new Hono().route('/claims', claimsRouter);
  const token = AuthService.generateTokens({
    userId: c.user.id,
    email: c.user.email,
    emailVerified: true,
    role: 'user',
  }).accessToken;
  const post = (path: string, body?: unknown) =>
    app.request(`/claims/${c.claimId}/${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  const res = await post('submit', {
    termsVersion: TERMS.version,
    earlyStart: true,
    termsTextVersion: '2026-12-30-draft',
    consequencesTextVersion: '2026-12-30-b',
  });
  expect(res.status).toBe(200);
  expect(await getOrder(c.claimId)).toMatchObject({
    earlyStart: true,
    termsTextVersion: '2026-12-30-draft',
    consequencesTextVersion: '2026-12-30-b',
  });
  expect((await post('identity-form-downloaded')).status).toBe(200);
  expect((await row(c.claimId)).identityFormDownloadedAt).not.toBeNull();
  await upload(c.user.id, c.claimId, 'certified_id_form');
  expect((await post('identity-form-downloaded')).status).toBe(409);
});

it('the daily run starts a check that did not start with the upload', async () => {
  const c = await readyToOrder();
  await order(c);
  const start = vi
    .spyOn(ClaimReviewService, 'startWhenComplete')
    .mockRejectedValueOnce(new Error('down'));
  await upload(c.user.id, c.claimId, 'certified_id_form');
  expect((await row(c.claimId)).reviewStatus).toBeNull();
  start.mockRestore();
  await ClaimReviewService.runDaily();
  expect((await row(c.claimId)).reviewStatus).toBe('pending');
});

it('an unchecked upload is a staff task and holds approval and release', async () => {
  const admin = await newUser('admin');
  const c = await readyToOrder({
    ocrData: null,
    uncheckedReason: 'not_recognised',
  });
  expect(await openTasks(c.claimId, 'upload_check')).toHaveLength(0);
  await order(c);
  expect(await openTasks(c.claimId, 'upload_check')).toHaveLength(1);
  await upload(c.user.id, c.claimId, 'certified_id_form');

  const state = await ClaimReviewService.getState(c.claimId);
  expect(state.uncheckedUploads).toMatchObject([
    { documentId: c.passportId, label: 'Passport copy' },
  ]);
  expect(state.release.block).toBe('unchecked_upload');
  await expect(ClaimReviewService.approve(c.claimId, admin.id)).rejects.toThrow(
    /verify these uploads first: Passport copy/
  );
  await verifyUpload(c.claimId, c.passportId, admin.id);
  const [doc] = await db
    .select()
    .from(documents)
    .where(eq(documents.id, c.passportId));
  expect(doc).toMatchObject({ checkedBy: admin.id });
  expect(await openTasks(c.claimId, 'upload_check')).toHaveLength(0);
  await expect(verifyUpload(c.claimId, c.passportId, admin.id)).rejects.toThrow(
    /not waiting/
  );
  await passChecks(c.claimId, admin.id);
  expect(await ClaimReviewService.approve(c.claimId, admin.id)).toEqual({
    released: false,
    // Approved; the pack still lacks data nobody entered here.
    block: 'pack_data_missing',
  });
});

it('a recognition outage flags the file too; a file that was read is not', async () => {
  const c = await readyToOrder({ ocrData: null });
  await upload(c.user.id, c.claimId, 'abmeldung');
  const docs = await ClaimsApplicationService.getClaimDocuments(
    c.claimId,
    c.user.id
  );
  expect(
    Object.fromEntries(
      docs.map((d) => [d.documentRole, d.document?.needsCheck])
    )
  ).toEqual({ passport: true, abmeldung: false });
  // Another service's claim is never flagged.
  const other = await ClaimsApplicationService.createClaim(c.user.id);
  const id = await upload(c.user.id, other.id, 'passport', { ocrData: null });
  const [doc] = await db.select().from(documents).where(eq(documents.id, id));
  expect(doc.uncheckedReason).toBeNull();
  expect(other.orderFlow).toBeNull();
  await db.delete(claimDocuments).where(eq(claimDocuments.claimId, other.id));
});

it('a filing-date reminder stops with the order; a sent one stays sent', async () => {
  const send = vi.spyOn(leadMail, 'sendLeadMail').mockResolvedValue(true);
  const c = await readyToOrder();
  const add = async (fields: Record<string, unknown>) => {
    const [l] = await db
      .insert(leads)
      .values({
        type: 'gpr-elig-reminder',
        email: c.user.email,
        reminderOptIn: true,
        fileFrom: '2027-04-01',
        reminderDueOn: '2027-02-01',
        partner: 'creet',
        ...fields,
      } as never)
      .returning();
    leadIds.push(l.id);
    return l.id as string;
  };
  const waiting = await add({});
  const sent = await add({ reminderSentAt: new Date('2026-12-01') });
  const other = await add({ email: `other-${tag}@example.com` });
  const lead = async (id: string) =>
    (await db.select().from(leads).where(eq(leads.id, id)))[0];

  await order(c);
  expect((await lead(waiting)).reminderStoppedAt).not.toBeNull();
  expect((await lead(sent)).reminderStoppedAt).toBeNull();

  // Ordered, but not marked: the check right before the mail catches it.
  await db
    .update(leads)
    .set({ reminderStoppedAt: null })
    .where(eq(leads.id, waiting));
  await processDueReminders(new Date('2027-02-01T08:00:00Z'));
  expect(await lead(waiting)).toMatchObject({
    reminderSentAt: null,
    partner: 'creet',
  });
  expect((await lead(waiting)).reminderStoppedAt).not.toBeNull();
  expect((await lead(other)).reminderSentAt).not.toBeNull();
  const to = send.mock.calls.map((x) => (x[0] as { to: string }).to);
  expect(to).toContain(`other-${tag}@example.com`);
  expect(to).not.toContain(c.user.email);

  const list = await listEligibilityLeads(
    leadListQuerySchema.parse({ type: 'reminder', status: 'stopped' })
  );
  expect(list.leads.map((l) => l.id)).toContain(waiting);
});

it('a free review shows its task, due date and who replied', async () => {
  const admin = await newUser('admin');
  const [review] = await db
    .insert(leads)
    .values({
      type: 'gpr-elig-review',
      email: `review-${tag}@example.com`,
      status: 'open',
    })
    .returning();
  leadIds.push(review.id);
  await StaffTaskSources.reviewRequested(db, review);
  const shown = async () =>
    (
      await listEligibilityLeads(
        leadListQuerySchema.parse({ type: 'review', id: review.id })
      )
    ).leads[0].followUp;
  expect(await shown()).toMatchObject({
    task: { status: 'open', dueDate: expect.stringMatching(/^\d{4}-/) },
    repliedBy: null,
  });
  await setEligibilityLeadStatus(review.id, 'replied', admin.id);
  expect(await shown()).toMatchObject({
    task: { status: 'done' },
    repliedBy: admin.email,
  });
  // Marked again by someone else: still the first person.
  const second = await newUser('admin');
  await setEligibilityLeadStatus(review.id, 'replied', second.id);
  expect((await shown())?.repliedBy).toBe(admin.email);
  // Reopened and answered again: the second person.
  await setEligibilityLeadStatus(review.id, 'open', admin.id);
  await setEligibilityLeadStatus(review.id, 'replied', second.id);
  expect((await shown())?.repliedBy).toBe(second.email);
});

it('a withdrawal before the release says nothing was filed yet', async () => {
  const c = await readyToOrder();
  await db
    .update(claimsTable)
    .set({ createdAt: new Date(Date.now() - 40 * 86_400_000) })
    .where(eq(claimsTable.id, c.claimId));
  await order(c);
  const details = await ContractWithdrawalService.identify({
    claimId: c.claimId,
    email: c.user.email,
    fullName: 'Juan Specimen',
    pensionTypeOrInstitution: 'Deutsche Rentenversicherung',
  });
  expect(details?.applicationAlreadySubmitted).toBe(false);
  // The 14 days count from the order, not from the start of the form.
  expect(details?.contractDate).toBe(
    (await row(c.claimId)).submittedAt?.toISOString()
  );
});

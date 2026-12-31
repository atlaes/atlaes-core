/**
 * Intake checks of a GPR claim against PostgreSQL: warn or refuse, only on
 * claims started with them, the point on the ATLAES check, V0901, routes.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { claimsTable } from '../drizzle/schema/claims';
import { intakeChecks } from '../drizzle/schema/intake-checks';
import { leads } from '../drizzle/schema/leads';
import { opsSettings } from '../drizzle/schema/ops-settings';
import {
  auditLogs,
  documents,
  signatures,
  users,
} from '../drizzle/schema/shared';
import claimsRouter from '../routes/claims';
import { addClaimFile, checksFor } from '../test/review-checks';
import { INTAKE_ITEM } from './claim-check-rules';
import { answerCheck } from './claim-checks';
import { ClaimReviewService } from './claim-review';
import { ClaimsApplicationService } from './claims-application';
import { openRequest } from './client-requests';
import { uploadForRequest } from './client-requests/client';
import * as clientA1002 from './drv-pack/a1002-form';
import { buildClientA1002 } from './drv-pack/client-a1002';
import * as mail from './email';
import {
  intakeNotes,
  saveLocalPension,
  startIntakeChecks,
} from './intake-checks';
import { GPR_ELIG_SIGNUP_TYPE } from './leads/gpr-eligibility';
import * as passportOcr from './passport-ocr';
import * as s3 from '../utils/s3';

const tag = Math.random().toString(36).slice(2, 8);
const userIds: string[] = [];
const TERMS = { version: '2026-12-17', ip: '203.0.113.7' };

const setting = (value: Record<string, string>) =>
  db
    .insert(opsSettings)
    .values({ key: 'intake_checks', value })
    .onConflictDoUpdate({ target: opsSettings.key, set: { value } });

beforeEach(() => {
  vi.spyOn(mail, 'sendOpsClaimAttentionEmail').mockResolvedValue(true as never);
  vi.spyOn(mail, 'sendOpsLawFirmActivityEmail').mockResolvedValue(
    true as never
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(opsSettings).where(eq(opsSettings.key, 'intake_checks'));
});
afterAll(async () => {
  await db.delete(claimsTable).where(inArray(claimsTable.userId, userIds));
  await db.delete(leads).where(inArray(leads.userId, userIds));
  await db.delete(documents).where(inArray(documents.userId, userIds));
  await db.delete(signatures).where(inArray(signatures.userId, userIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

async function newUser(role: 'user' | 'admin' = 'user') {
  const email = `intake-${tag}-${userIds.length}@example.com`;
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
async function ready(
  data: Record<string, unknown> = {},
  passport: Record<string, unknown> = {},
  before?: (claimId: string, user: { id: string }) => Promise<unknown>
) {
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
    ...data,
  } as never);
  await before?.(claimId, user);
  await upload(user.id, claimId, 'passport', {
    ocrData: { ...PASSPORT_READ, documentType: 'passport', ...passport },
  });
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
  return { user, claimId };
}

const order = (c: { user: { id: string }; claimId: string }) =>
  ClaimsApplicationService.submitClaim(c.claimId, c.user.id, TERMS, {
    earlyStart: false,
  });
const row = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];
const intakePoint = async (claimId: string) =>
  (await checksFor(claimId)).states.find((s) => s.key === INTAKE_ITEM);
/** As a claim started before the migration. */
const startedBefore = (claimId: string) =>
  db.delete(intakeChecks).where(eq(intakeChecks.claimId, claimId));
const EXPIRED = { passportExpiryDate: '2020-01-01' };
const PO_BOX = { currentAddressLine1: 'P.O. Box 12' };

const call = async (
  user: { id: string; email: string },
  method: string,
  path: string,
  body?: unknown
) => {
  const token = AuthService.generateTokens({
    userId: user.id,
    email: user.email,
    emailVerified: true,
    role: 'user',
  }).accessToken;
  const res = await new Hono()
    .route('/claims', claimsRouter)
    .request(`/claims${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  return { status: res.status, body: await res.json() };
};

it('warns by default: the client orders, and staff must decide', async () => {
  const c = await ready(
    { ...EXPIRED, ...PO_BOX },
    { documentType: 'national_id' }
  );
  const { body } = await call(c.user, 'GET', `/${c.claimId}/intake-checks`);
  expect(
    body.intake.warnings.map((w: { key: string; mode: string }) => [
      w.key,
      w.mode,
    ])
  ).toEqual([
    ['national_id', 'warn'],
    ['expired_passport', 'warn'],
    ['po_box', 'warn'],
  ]);
  expect((await order(c)).status).toBe('submitted');

  await addClaimFile(c.claimId, 'certified_id_form');
  const point = (await intakePoint(c.claimId))!;
  expect(point.answer).toBeNull();
  expect(point.label).toMatch(/national ID card.*expired on 2020.*PO box/);
  // Every other point in order: the approval still waits for this one.
  for (const s of (await checksFor(c.claimId)).states)
    if (s.key !== INTAKE_ITEM)
      await answerCheck(c.claimId, c.user.id, {
        item: s.key,
        answer: 'ok',
        seen: s.version,
      });
  await ClaimReviewService.startReview(c.claimId, { triggeredBy: 'admin' });
  await expect(
    ClaimReviewService.approve(c.claimId, c.user.id)
  ).rejects.toThrow(/not checked yet: From the application/);
  await answerCheck(c.claimId, c.user.id, {
    item: INTAKE_ITEM,
    answer: 'ok',
    seen: point.version,
  });
  expect((await intakePoint(c.claimId))!.answer).toBe('ok');

  // Another finding later: the old answer does not cover it.
  await db
    .update(claimsTable)
    .set({ passportExpiryDate: '2040-01-01' })
    .where(eq(claimsTable.id, c.claimId));
  expect(await intakePoint(c.claimId)).toMatchObject({
    answer: null,
    outdated: true,
  });
});

it('an expired scan never passes unseen, whatever the client types', async () => {
  // Checked at the step and at the order, "refuse" switched on in between.
  const typed = await ready({ passportExpiryDate: '2040-01-01' }, EXPIRED);
  const empty = await ready({}, EXPIRED);
  await setting({ expired_passport: 'refuse' });
  await expect(order(empty)).rejects.toThrow(/2020-01-01.*cannot continue/);
  expect((await order(typed)).status).toBe('submitted');
  expect((await intakePoint(typed.claimId))!.label).toMatch(
    /expired on 2020-01-01.*scan says.*2020-01-01.*application says 2040-01-01/
  );
});

it('a corrected date opens an accepted point again', async () => {
  const c = await ready(
    { passportExpiryDate: '2020-12-30' },
    {
      passportExpiryDate: '',
    }
  );
  await order(c);
  const accept = async () =>
    answerCheck(c.claimId, c.user.id, {
      item: INTAKE_ITEM,
      answer: 'ok',
      seen: (await intakePoint(c.claimId))!.version,
    });
  await accept();
  const change = (data: object) =>
    db.update(claimsTable).set(data).where(eq(claimsTable.id, c.claimId));
  await change({ passportExpiryDate: '2020-01-01' });
  expect(await intakePoint(c.claimId)).toMatchObject({
    answer: null,
    outdated: true,
  });
  // Another PO box is another address to decide on.
  await change(PO_BOX);
  await accept();
  await change({ currentAddressLine1: 'P.O. Box 99' });
  expect((await intakePoint(c.claimId))!.outdated).toBe(true);
});

it('staff move the client to a listed country: the question is open', async () => {
  const c = await ready();
  await order(c);
  expect(await intakePoint(c.claimId)).toBeUndefined();
  await db
    .update(claimsTable)
    .set({ currentCountry: 'RS' })
    .where(eq(claimsTable.id, c.claimId));
  expect((await intakePoint(c.claimId))!.label).toMatch(
    /not asked about the state pension system of Serbia/
  );
});

it('a passport replaced after the order is read, or staff are told', async () => {
  vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined as never);
  const read = vi.spyOn(passportOcr, 'extractPassportData');
  const pdf = () =>
    new File(['%PDF-1.4'], 'new.pdf', { type: 'application/pdf' });
  const c = await ready({}, { documentType: 'national_id' });
  await order(c);
  const send = async () => {
    const { request } = await db.transaction((tx: any) =>
      openRequest(
        tx,
        {
          claimId: c.claimId,
          kind: 'correction',
          text: 'Please upload your passport',
          documentRole: 'passport',
        },
        { actorId: c.user.id }
      )
    );
    await uploadForRequest(c.user.id, request.id, pdf());
  };
  const label = async () => (await intakePoint(c.claimId))?.label;

  // Not read: the flag stays as a note.
  read.mockResolvedValue({ success: false, reason: 'unavailable' });
  await send();
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  expect(await label()).toMatch(
    /replaced \(the file before looked like a national ID card\)/
  );

  // Staff replace it; read as a card again.
  const answer = (more: object) =>
    read.mockResolvedValue({
      success: true,
      data: { ...PASSPORT_READ, ...more },
    } as never);
  answer({ documentType: 'national_id' });
  await ClaimReviewService.replaceDocument(
    c.claimId,
    c.user.id,
    pdf(),
    'passport'
  );
  await vi.waitFor(async () =>
    expect(await label()).toMatch(/upload looks like a national ID card/)
  );

  // A passport at last, but an expired one.
  answer({ documentType: 'passport', ...EXPIRED });
  await ClaimReviewService.replaceDocument(
    c.claimId,
    c.user.id,
    pdf(),
    'passport'
  );
  await vi.waitFor(async () =>
    expect(await label()).toMatch(/: the passport expired on 2020-01-01$/)
  );

  // A valid one settles it.
  answer({ documentType: 'passport' });
  await ClaimReviewService.replaceDocument(
    c.claimId,
    c.user.id,
    pdf(),
    'passport'
  );
  await vi.waitFor(async () => expect(await label()).toBeUndefined());
});

it('a claim from before is not read again', async () => {
  vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined as never);
  const read = vi.spyOn(passportOcr, 'extractPassportData');
  const c = await ready({}, {}, startedBefore);
  await order(c);
  await ClaimReviewService.replaceDocument(
    c.claimId,
    c.user.id,
    new File(['%PDF-1.4'], 'new.pdf', { type: 'application/pdf' }),
    'passport'
  );
  await new Promise((r) => setTimeout(r, 200));
  expect(read).not.toHaveBeenCalled();
  expect(await intakePoint(c.claimId)).toBeUndefined();
});

it('a clean application gets no extra point', async () => {
  const c = await ready({ passportExpiryDate: '2030-01-01' });
  await order(c);
  expect(await intakePoint(c.claimId)).toBeUndefined();
  await expect(
    answerCheck(c.claimId, c.user.id, {
      item: INTAKE_ITEM,
      answer: 'ok',
      seen: '',
    })
  ).rejects.toThrow('unknown point');
});

it.each([
  ['national_id', {}, { documentType: 'national_id' }, 'passportUpload'],
  ['expired_passport', EXPIRED, {}, 'passportUpload'],
  ['po_box', PO_BOX, {}, 'currentAddress'],
] as const)(
  'refuses %s at its step and at the order',
  async (key, data, passport, step) => {
    const c = await ready(data, passport);
    await setting({ [key]: 'refuse' });
    const res = await call(c.user, 'PUT', `/${c.claimId}/steps/${step}`, {
      completed: true,
    });
    expect(res.status).toBe(422);
    expect(res.body.error).toContain('cannot continue');
    await expect(order(c)).rejects.toThrow(/cannot continue/);
    expect((await row(c.claimId)).status).toBe('draft');
  }
);

it('leaves claims from before alone, whatever the setting', async () => {
  const c = await ready(
    { ...EXPIRED, ...PO_BOX, currentCountry: 'TR' },
    { documentType: 'national_id' },
    startedBefore
  );
  await setting({
    national_id: 'refuse',
    expired_passport: 'refuse',
    po_box: 'refuse',
    paying_abroad: 'refuse',
  });
  const { body } = await call(c.user, 'GET', `/${c.claimId}/intake-checks`);
  expect(body.intake).toEqual({
    applies: false,
    warnings: [],
    localPension: null,
  });
  expect((await order(c)).status).toBe('submitted');
  expect(await intakePoint(c.claimId)).toBeUndefined();
  expect((await row(c.claimId)).v0901Answers ?? null).toBeNull();
});

it('checks only claims for a German pension refund', async () => {
  const user = await newUser();
  const { id } = await ClaimsApplicationService.createClaim(
    user.id,
    undefined,
    'vbl_refund'
  );
  expect(
    await db.select().from(intakeChecks).where(eq(intakeChecks.claimId, id))
  ).toEqual([]);
  await ClaimsApplicationService.updateClaim(id, user.id, PO_BOX as never);
  await setting({ po_box: 'refuse' });
  await expect(
    ClaimsApplicationService.markStepComplete(id, user.id, 'currentAddress')
  ).resolves.toMatchObject({ currentAddress: true });
});

it('needs the pension answer in the listed countries and fills V0901', async () => {
  await expect(ready({ currentCountry: 'TR' })).rejects.toThrow(
    /state pension system of Türkiye/
  );
  const c = await ready({ currentCountry: 'TR' }, {}, (id, user) =>
    saveLocalPension(id, user.id, { country: 'TR', answer: 'yes-currently' })
  );
  // Set by staff before: kept.
  await db
    .update(claimsTable)
    .set({ v0901Answers: { currentlyInsuredAbroad: false } })
    .where(eq(claimsTable.id, c.claimId));
  await order(c);
  expect((await row(c.claimId)).v0901Answers).toEqual({
    foreignContributions: true,
    currentlyInsuredAbroad: false,
  });
  expect((await intakePoint(c.claimId))!.label).toContain('Türkiye');
  // Ordered: the client no longer changes it.
  expect(
    (
      await call(c.user, 'PUT', `/${c.claimId}/intake-checks/local-pension`, {
        country: 'TR',
        answer: 'no',
      })
    ).status
  ).toBe(409);
});

it('an answer about another country does not count', async () => {
  await expect(
    ready({ currentCountry: 'RS' }, {}, (id, user) =>
      saveLocalPension(id, user.id, { country: 'TR', answer: 'no' })
    )
  ).rejects.toThrow(/Serbia/);
});

it('the routes are for the owner; the check pre-selects the answer', async () => {
  const user = await newUser();
  const other = await newUser();
  const { id } = await ClaimsApplicationService.createClaim(
    user.id,
    undefined,
    'drv_refund'
  );
  const path = `/${id}/intake-checks`;
  const answer = { country: 'TR', answer: 'not-any-more' };
  expect((await call(other, 'GET', path)).status).toBe(404);
  expect(
    (await call(other, 'PUT', `${path}/local-pension`, answer)).status
  ).toBe(404);
  expect(
    (
      await call(user, 'PUT', `${path}/local-pension`, {
        country: 'DE',
        answer: 'no',
      })
    ).status
  ).toBe(400);

  await db.insert(leads).values({
    type: GPR_ELIG_SIGNUP_TYPE,
    email: user.email,
    userId: user.id,
    answers: { residence: 'TR', localPension: 'yes-currently' },
  } as never);
  expect(
    (await call(user, 'GET', path)).body.intake.localPension
  ).toMatchObject({ country: 'TR', answer: 'yes-currently', fromCheck: true });
  expect(
    (await call(user, 'PUT', `${path}/local-pension`, answer)).status
  ).toBe(200);
  expect(
    (await call(user, 'GET', path)).body.intake.localPension
  ).toMatchObject({ country: 'TR', answer: 'not-any-more', fromCheck: false });
});

it('a place of birth of spaces is missing', async () => {
  const c = await ready();
  await db
    .update(claimsTable)
    .set({ placeOfBirth: '   ' })
    .where(eq(claimsTable.id, c.claimId));
  await expect(order(c)).rejects.toThrow(/Place of birth is required/);
});

it.each(['vbl_refund', 'bav_cashout'] as const)(
  'spaces as the place of birth pass for %s as before',
  async (caseType) => {
    const user = await newUser();
    const { id } = await ClaimsApplicationService.createClaim(
      user.id,
      undefined,
      caseType
    );
    const error = async (placeOfBirth: string | null) => {
      await db
        .update(claimsTable)
        .set({ placeOfBirth })
        .where(eq(claimsTable.id, id));
      return ClaimsApplicationService.submitClaim(id, user.id, TERMS).then(
        () => '',
        (e: Error) => e.message
      );
    };
    expect(await error(null)).toContain('Place of birth is required');
    expect(await error('   ')).not.toContain('Place of birth is required');
  }
);

it('the A1002 does not call an ID card a passport', async () => {
  const build = vi.spyOn(clientA1002, 'buildA1002');
  for (const [type, number] of [
    ['passport', 'P0000000A'],
    ['national_id', undefined],
  ] as const) {
    const c = await ready({}, { documentType: type });
    await db
      .update(claimsTable)
      .set({ orderFlow: null })
      .where(eq(claimsTable.id, c.claimId));
    await buildClientA1002(c.claimId, c.user.id);
    expect(build.mock.lastCall![0].passport?.number).toBe(number);
  }
});

it('between a deploy and its migration nothing is checked or broken', async () => {
  const c = await ready(EXPIRED);
  const claim = await row(c.claimId);
  await db
    .transaction(async (tx: any) => {
      await tx.execute(
        sql`ALTER TABLE claims.intake_checks RENAME TO intake_checks_later`
      );
      await startIntakeChecks(tx, claim);
      expect(await intakeNotes(claim, tx)).toEqual([]);
      // The caller's transaction still works.
      expect(
        await tx.select({ id: users.id }).from(users).limit(1)
      ).toHaveLength(1);
      throw new Error('undo');
    })
    .catch((e: Error) => expect(e.message).toBe('undo'));
  expect((await intakeNotes(claim))[0].key).toBe('expired_passport');
});

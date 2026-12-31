/**
 * "Sign again" against PostgreSQL (launch task 58): claims signed before
 * keep their pack, only a changed document is signed again, an old link
 * cannot be used, and a pack holds authorised versions only.
 */
import { readFileSync } from 'fs';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { Hono } from 'hono';
import { eq, inArray, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { db } from '../utils/db';
import * as s3 from '../utils/s3';
import * as mail from '../services/email';
import { AuthService } from '../utils/auth';
import {
  auditLogs,
  documents,
  lawFirms,
  signatures,
  users,
} from '../drizzle/schema/shared';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import { clientRequests } from '../drizzle/schema/client-requests';
import { documentAuthorisations } from '../drizzle/schema/document-authorisations';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { ClientDetailsService } from '../services/client-details-admin';
import { DirectSubmissionService } from '../services/direct-submission';
import { recordOrderSignature } from '../services/document-signing/store';
import * as drvPack from '../services/drv-pack/pack';
import * as directPack from '../services/drv-pack/direct-pack';
import { signaturesMissing } from '../services/identity-correction-state';
import { LawFirmService } from '../services/law-firm';
import account from './account';
import identityCorrections from './identity-corrections-admin';
import clientRequestsAdmin from './client-requests-admin';
import signingAdmin, { accountSigning } from './document-signing';

const tag = `ds${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono();
app.route('/api/account', account);
app.route('/api/account/signing', accountSigning);
app.route('/api/admin/document-signing', signingAdmin);
app.route('/api/admin/client-requests', clientRequestsAdmin);
app.route('/api/admin/identity-corrections', identityCorrections);

const userIds: string[] = [];
const claimIds: string[] = [];
let firmId = '';
const who: Record<string, { id: string; token: string }> = {};
let pdf: Buffer;
let stored: Map<string, Buffer>;
let correctionMail: ReturnType<typeof vi.spyOn>;
const SIGNED = new Date('2026-05-04T10:00:00Z');
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

async function makeUser(name: string, role: string) {
  const [u] = await db
    .insert(users)
    .values({
      email: `${tag}-${name}@example.com`,
      emailVerified: true,
      authProvider: 'magic_link',
      role,
    })
    .returning();
  userIds.push(u.id);
  who[name] = {
    id: u.id,
    token: AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role,
      mfa: Math.floor(Date.now() / 1000),
    }).accessToken,
  };
}

type NewClaim = Partial<typeof claimsTable.$inferInsert>;
/** Signed with the order; `recorded` false: as before the migration. */
async function makeClaim(extra: NewClaim = {}, recorded = true) {
  const [signature] = await db
    .insert(signatures)
    .values({
      userId: who.client.id,
      signatureData: PNG,
      createdAt: SIGNED,
    })
    .returning();
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId: who.client.id,
      caseType: 'drv_refund',
      status: 'processing',
      firstName: 'Asha',
      lastName: 'Specimen',
      dateOfBirth: '1990-03-12',
      nationality: 'IN',
      passportNumber: 'X0000000',
      placeOfBirth: 'Pune',
      currentAddressLine1: '1 Example Road',
      currentCity: 'Pune',
      currentPostalCode: '411001',
      currentCountry: 'IN',
      germanStreet: 'Musterstraße 1',
      germanPostalCode: '10115',
      germanCity: 'Berlin',
      moveOutDate: '2023-01-31',
      vsnr: '65120390S512',
      sex: 'female',
      germanContributionMonths: 38,
      handlingRoute: 'law_firm',
      lawFirmId: firmId,
      lawFirmRef: 'AZ-1',
      reviewStatus: 'approved',
      signatureId: signature.id,
      submittedAt: SIGNED,
      ...extra,
    })
    .returning();
  claimIds.push(claim.id);
  if (recorded)
    await db.transaction((tx: any) => recordOrderSignature(tx, claim, SIGNED));
  return claim.id;
}
const direct: NewClaim = {
  handlingRoute: 'direct',
  lawFirmId: null,
  lawFirmRef: null,
  accountHolderName: 'Asha Specimen',
  bankName: 'Example Bank',
  iban: 'DE89370400440532013000',
  swiftBic: 'COBADEFFXXX',
  bankCountry: 'DE',
};

async function call(
  as: string,
  method: string,
  path: string,
  body?: object
): Promise<{ status: number; body: any }> {
  const res = await app.request(path, {
    method,
    headers: {
      Authorization: `Bearer ${who[as].token}`,
      'Content-Type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json() };
}
const stateOf = async (id: string) =>
  (await call('manager', 'GET', `/api/admin/document-signing/claims/${id}`))
    .body.signing;
const statusOf = async (id: string) =>
  Object.fromEntries(
    (await stateOf(id)).documents.map((d: any) => [d.paper, d.status])
  );
const ask = (id: string, body: object = {}, as = 'case') =>
  call(as, 'POST', `/api/admin/document-signing/claims/${id}/ask`, {
    message: 'Your street was corrected. Please sign the form again.',
    ...body,
  });
const asked = async (id: string): Promise<string> => {
  const r = await ask(id);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.requestId;
};
const open = (requestId: string, as = 'client') =>
  call(as, 'GET', `/api/account/signing/${requestId}`);
const sign = async (requestId: string, documents?: string[], as = 'client') =>
  call(as, 'POST', `/api/account/signing/${requestId}/confirm`, {
    documents:
      documents ??
      (await open(requestId)).body.signing.documents.map((d: any) => d.id),
  });
const move = (id: string, street = '2 Example Road') =>
  ClientDetailsService.update(id, who.manager.id, {
    currentAddressLine1: street,
  });
const claimOf = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];
const rowsOf = (id: string) =>
  db
    .select()
    .from(documentAuthorisations)
    .where(eq(documentAuthorisations.claimId, id))
    .orderBy(documentAuthorisations.paper, documentAuthorisations.version);
const requestOf = async (id: string) =>
  (await db.select().from(clientRequests).where(eq(clientRequests.id, id)))[0];
const signatureTasks = async (id: string) =>
  (await db.select().from(staffTasks).where(eq(staffTasks.claimId, id))).filter(
    (t) => t.dedupeKey?.startsWith('identity_signatures:')
  );
const packOf = async (id: string, preview = false) => {
  const build = vi.spyOn(drvPack, 'buildSubmissionPack');
  await LawFirmService.buildPack(await claimOf(id), who.manager.id, {
    aktenzeichen: 'AZ-1',
    date: new Date('2026-12-01T10:00:00Z'),
    preview,
  });
  const input = build.mock.calls.at(-1)![0];
  build.mockRestore();
  return input;
};
async function addFile(id: string, name = 'signed.pdf') {
  const [d] = await db
    .insert(documents)
    .values({
      userId: who.client.id,
      fileName: name,
      fileType: 'application/pdf',
      fileSize: 100,
      s3Key: `test/${id}/${name}`,
    })
    .returning();
  await db
    .insert(claimDocuments)
    .values({ claimId: id, documentId: d.id, documentRole: 'other' as any });
  return d.id;
}

beforeAll(async () => {
  const doc = await PDFDocument.create();
  doc.addPage([400, 300]).drawText('Specimen');
  pdf = Buffer.from(await doc.save());
  const [f] = await db
    .insert(lawFirms)
    .values({ name: `Firm ${tag}`, active: true })
    .returning();
  firmId = f.id;
  await makeUser('client', 'user');
  await makeUser('stranger', 'user');
  await makeUser('manager', 'admin');
  await makeUser('case', 'admin');
  await makeUser('caller', 'admin');
  await db.insert(staffRoles).values([
    { userId: who.case.id, role: 'case_manager' },
    { userId: who.caller.id, role: 'caller' },
  ]);
});
beforeEach(() => {
  stored = new Map();
  vi.spyOn(mail, 'sendOpsLawFirmActivityEmail').mockResolvedValue(true);
  vi.spyOn(mail, 'sendOpsClaimAttentionEmail').mockResolvedValue(true);
  correctionMail = vi
    .spyOn(mail, 'sendClaimCorrectionRequestEmail')
    .mockResolvedValue(true) as any;
  vi.spyOn(s3, 'uploadFile').mockImplementation(async (key, body) => {
    stored.set(key, body as Buffer);
  });
  vi.spyOn(s3, 'deleteFile').mockImplementation(async (key) => {
    stored.delete(key);
  });
  vi.spyOn(s3, 'downloadFile').mockImplementation(async () => pdf);
  vi.spyOn(s3, 'getPresignedUrl').mockImplementation(
    async (key) => `https://files.example/${key}`
  );
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(documents).where(inArray(documents.userId, userIds));
  await db.delete(signatures).where(inArray(signatures.userId, userIds));
  await db.delete(auditLogs).where(inArray(auditLogs.resourceId, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('claims signed before (migration 0124)', () => {
  const migrate = async () => {
    const file = new URL(
      '../drizzle/migrations/0124_document_authorisations.sql',
      import.meta.url
    );
    for (const part of readFileSync(file, 'utf8').split(
      '--> statement-breakpoint'
    ))
      await db.execute(sql.raw(part));
  };

  it('keeps the signature on every document, changes no claim and runs twice', async () => {
    const id = await makeClaim({ lawFirmReleasedAt: new Date() }, false);
    const posted = await makeClaim(
      { lawFirmReleasedAt: new Date(), lawFirmSubmittedAt: new Date() },
      false
    );
    const draft = await makeClaim({ status: 'draft' }, false);
    const unsigned = await makeClaim({ signatureId: null }, false);
    const other = await makeClaim({ caseType: 'vbl_refund' }, false);
    const before = await claimOf(id);
    const packBefore = await packOf(id);

    await migrate();
    const first = await rowsOf(id);
    await migrate();
    expect(await rowsOf(id)).toEqual(first);
    expect(first.map((r) => r.paper)).toEqual([
      'a1310',
      'direct_forms',
      'poa',
      'reply',
    ]);
    for (const r of first)
      expect(r).toMatchObject({
        state: 'authorised',
        source: 'existing',
        version: 1,
        authorisedAt: SIGNED,
        signatureId: before.signatureId,
        signerId: who.client.id,
      });
    expect(await claimOf(id)).toEqual(before);
    expect(await rowsOf(posted)).toHaveLength(4);
    for (const none of [draft, unsigned, other])
      expect(await rowsOf(none)).toHaveLength(0);

    // The pack is the same as before, and nobody is asked for anything.
    expect(await signaturesMissing(id)).toBe(false);
    const { signedOn, ...after } = await packOf(id);
    expect(signedOn).toEqual({});
    expect({ ...after }).toEqual(
      expect.objectContaining({
        client: packBefore.client,
        renewed: packBefore.renewed,
      })
    );
    expect(await signatureTasks(id)).toHaveLength(0);
  });

  it('the snapshot is the one the code compares with', async () => {
    const old = await makeClaim({}, false);
    await migrate();
    const ordered = await makeClaim();
    const details = async (id: string) =>
      (await rowsOf(id)).map((r) => r.details);
    expect(await details(old)).toEqual(await details(ordered));
  });

  it('a document that waits after a correction stays open', async () => {
    const id = await makeClaim({}, false);
    const r = await call(
      'case',
      'POST',
      `/api/admin/identity-corrections/claims/${id}`,
      {
        person: 'applicant',
        values: { passportNumber: 'X1111111' },
        shown: { passportNumber: 'X0000000' },
        reason: 'Typing error',
        evidenceDocumentId: await addFile(id, 'passport.pdf'),
      }
    );
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await migrate();
    expect((await rowsOf(id)).map((v) => v.paper)).toEqual([
      'a1310',
      'direct_forms',
      'reply',
    ]);
    expect(await signaturesMissing(id)).toBe(true);
    expect(await statusOf(id)).toMatchObject({
      a1310: 'signed',
      poa: 'needs_signature',
    });
  });
});

describe('a signed document changes', () => {
  it('only that document needs a signature, and staff see it', async () => {
    const id = await makeClaim();
    expect(await signaturesMissing(id)).toBe(false);
    await move(id);
    expect(await signaturesMissing(id)).toBe(true);
    expect(await statusOf(id)).toEqual({
      a1310: 'needs_signature',
      poa: 'signed',
      reply: 'signed',
    });
    const [task] = await signatureTasks(id);
    expect(task.status).toBe('open');
    expect(task.detail).toContain('A1310');
    expect(task.detail).not.toContain('Power of attorney');
    // The firm gets no pack; the preview shows the empty line.
    await expect(packOf(id)).rejects.toThrow(/has not signed it again/);
    expect((await packOf(id, true)).renewed).toEqual({ a1310: null });
    // Changed back: what the client signed is right again.
    await move(id, '1 Example Road');
    expect(await signaturesMissing(id)).toBe(false);
    expect((await signatureTasks(id))[0].status).toBe('done');
  });

  it('the client signs it once; the other documents keep their day', async () => {
    const id = await makeClaim({ lawFirmReleasedAt: new Date() });
    await move(id);
    const requestId = await asked(id);
    expect(correctionMail).toHaveBeenCalledTimes(1);
    expect(correctionMail.mock.calls[0][1]).toMatchObject({ signOnly: true });
    expect(await claimOf(id)).toMatchObject({
      reviewStatus: 'changes_requested',
      lawFirmReleasedAt: null,
    });
    expect(await statusOf(id)).toMatchObject({ a1310: 'waiting' });
    expect((await signatureTasks(id))[0].detail).toContain('with the client');

    const { signing } = (await open(requestId)).body;
    expect(signing).toMatchObject({
      state: 'open',
      button: 'Sign and send to our team',
      confirmationText:
        'I confirm that the information provided is complete and correct and authorise the use of my previously provided signature on this document.',
    });
    expect(signing.documents).toHaveLength(1);
    expect(signing.documents[0].label).toBe('Payment form (A1310)');

    const done = await sign(requestId);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.signing.state).toBe('signed');
    const a1310 = (await rowsOf(id)).filter((r) => r.paper === 'a1310');
    expect(a1310.map((r) => [r.version, r.state, r.source])).toEqual([
      [1, 'superseded', 'order'],
      [2, 'authorised', 'online'],
    ]);
    expect(a1310[1]).toMatchObject({
      signerId: who.client.id,
      confirmationText: signing.confirmationText,
    });
    // Both files stay: what was shown, and the signed one.
    expect(stored.has(a1310[1].shownS3Key!)).toBe(true);
    expect(stored.has(a1310[1].signedS3Key!)).toBe(true);

    // Back in the check by a person, nothing released by itself.
    expect(await claimOf(id)).toMatchObject({
      reviewStatus: 'pending',
      lawFirmReleasedAt: null,
    });
    expect((await requestOf(requestId)).state).toBe('received');
    expect((await signatureTasks(id))[0].status).toBe('done');
    const pack = await packOf(id);
    expect(pack.renewed).toEqual({});
    expect(pack.client.signaturePng).toBeTruthy();
    expect(pack.client.signedAt).toEqual(SIGNED);
    expect(Object.keys(pack.signedOn!)).toEqual(['a1310']);
    // The link is used up.
    expect((await sign(requestId, [a1310[1].id])).status).toBe(409);
  });

  it('a second change makes the link useless', async () => {
    const id = await makeClaim();
    await move(id);
    const requestId = await asked(id);
    const shown = (await open(requestId)).body.signing.documents.map(
      (d: any) => d.id
    );
    await move(id, '3 Example Road');
    expect((await open(requestId)).body.signing).toMatchObject({
      state: 'outdated',
      documents: [],
    });
    const late = await sign(requestId, shown);
    expect([late.status, late.body.code]).toEqual([409, 'changed']);
    expect((await requestOf(requestId)).state).toBe('closed');
    expect(await statusOf(id)).toMatchObject({ a1310: 'needs_signature' });

    const next = await asked(id);
    expect(next).not.toBe(requestId);
    expect((await sign(next)).status).toBe(200);
    expect(await signaturesMissing(id)).toBe(false);
  });

  it('a change that no service reported is refused, too', async () => {
    const id = await makeClaim();
    await move(id);
    const requestId = await asked(id);
    const shown = (await open(requestId)).body.signing.documents.map(
      (d: any) => d.id
    );
    await db
      .update(claimsTable)
      .set({ currentCity: 'Goa' })
      .where(eq(claimsTable.id, id));
    expect((await sign(requestId, shown)).status).toBe(409);
    expect(
      (await rowsOf(id)).some(
        (r) => r.source === 'online' && r.state === 'authorised'
      )
    ).toBe(false);
  });

  it('signs a correction of the name on both papers, each confirmed', async () => {
    const id = await makeClaim();
    await call('case', 'POST', `/api/admin/identity-corrections/claims/${id}`, {
      person: 'applicant',
      values: { firstName: 'Ashaa' },
      shown: { firstName: 'Asha' },
      reason: 'Typing error',
      evidenceDocumentId: await addFile(id, 'passport.pdf'),
    });
    const requestId = await asked(id);
    const { documents: docs } = (await open(requestId)).body.signing;
    expect(docs).toHaveLength(2);
    expect((await sign(requestId, [docs[0].id])).status).toBe(400);
    expect((await sign(requestId)).status).toBe(200);
    expect(await signaturesMissing(id)).toBe(false);
    expect(await packOf(id)).toMatchObject({ renewed: {} });
  });

  it('completing the insurance number asks nobody', async () => {
    const id = await makeClaim({ vsnr: null });
    await db
      .update(claimsTable)
      .set({ vsnr: '65120390S512' })
      .where(eq(claimsTable.id, id));
    expect(await signaturesMissing(id)).toBe(false);
  });

  it('a posted application stays as it is', async () => {
    const id = await makeClaim({
      lawFirmReleasedAt: new Date(),
      lawFirmSubmittedAt: new Date(),
    });
    await move(id);
    expect(await signatureTasks(id)).toHaveLength(0);
    expect(await statusOf(id)).toMatchObject({ a1310: 'signed' });
    expect((await ask(id)).status).toBe(409);
  });

  it('posting it meanwhile ends the request', async () => {
    const id = await makeClaim();
    await move(id);
    const requestId = await asked(id);
    await db
      .update(claimsTable)
      .set({ lawFirmSubmittedAt: new Date() })
      .where(eq(claimsTable.id, id));
    expect((await open(requestId)).body.signing.state).toBe('outdated');
  });
});

describe('who and what', () => {
  it('only the client themselves, only callers with the right role', async () => {
    const id = await makeClaim();
    await move(id);
    expect((await ask(id, {}, 'caller')).status).toBe(403);
    expect((await ask(id, {}, 'client')).status).toBe(403);
    const requestId = await asked(id);
    const ids = (await open(requestId)).body.signing.documents.map(
      (d: any) => d.id
    );
    expect((await open(requestId, 'stranger')).status).toBe(404);
    expect((await sign(requestId, ids, 'stranger')).status).toBe(404);
    // The same question again does not make a second one.
    expect((await ask(id)).body.code).toBe('already_open');
  });

  it('nothing to ask while no document changed', async () => {
    expect((await ask(await makeClaim())).status).toBe(409);
  });

  it('takes no upload or written answer instead, and no "send back"', async () => {
    const id = await makeClaim();
    await move(id);
    const requestId = await asked(id);
    const answer = () =>
      call('client', 'POST', `/api/account/tasks/${requestId}/answer`, {
        text: 'I agree',
      });
    expect((await answer()).status).toBe(400);
    expect((await sign(requestId)).status).toBe(200);
    const back = await call(
      'case',
      'POST',
      `/api/admin/client-requests/${requestId}/reopen`,
      { reason: 'Again' }
    );
    expect(back.body.code).toBe('sign_again');
  });

  it('staff settle the request: the document is open again', async () => {
    const id = await makeClaim();
    await move(id);
    const requestId = await asked(id);
    await call(
      'case',
      'POST',
      `/api/admin/client-requests/${requestId}/close`,
      { reason: 'Comes by post' }
    );
    expect(await statusOf(id)).toMatchObject({ a1310: 'needs_signature' });
    expect((await signatureTasks(id))[0].detail).not.toContain(
      'with the client'
    );
  });

  it('Oldenburg-Bremen: never the online signature for A1310 and PoA', async () => {
    // Prefix 28 with an account carrier outside a treaty.
    const olb = await makeClaim({
      vsnr: '28120390S512',
      nationality: 'AU',
      currentCountry: 'AU',
    });
    await move(olb);
    expect(await statusOf(olb)).toMatchObject({ a1310: 'needs_original' });
    expect((await ask(olb)).body.code).toBe('paper_original');
  });

  it('a signed paper on file can be confirmed; a later change ends it', async () => {
    const id = await makeClaim();
    await move(id);
    const documentId = await addFile(id);
    const scan = (paper: string, doc = documentId) =>
      call('case', 'POST', `/api/admin/document-signing/claims/${id}/scan`, {
        paper,
        documentId: doc,
      });
    expect((await scan('poa')).status).toBe(409);
    const r = await scan('a1310');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await signaturesMissing(id)).toBe(false);
    const pack = await packOf(id);
    expect(pack.renewed!.a1310).toBeInstanceOf(Uint8Array);
    await move(id, '4 Example Road');
    expect(await signaturesMissing(id)).toBe(true);
    expect((await scan('a1310')).status).toBe(409);
  });
});

describe('direct route', () => {
  it('signs the forms as one set with the new day', async () => {
    const id = await makeClaim(direct);
    await move(id);
    expect(await statusOf(id)).toEqual({ direct_forms: 'needs_signature' });
    const r = await ask(id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.emailed).toBe(false);
    expect(correctionMail).not.toHaveBeenCalled();
    expect((await claimOf(id)).reviewStatus).toBe('approved');
    expect((await sign(r.body.requestId)).status).toBe(200);
    expect(await signaturesMissing(id)).toBe(false);
    const build = vi.spyOn(directPack, 'buildDirectSubmissionPack');
    await DirectSubmissionService.generate(id, { id: who.manager.id });
    const { client } = build.mock.calls[0][0];
    expect(client.signaturePng).toBeTruthy();
    expect(client.signedAt!.getTime()).toBeGreaterThan(SIGNED.getTime());
  });

  it('another account in between: not what the client read', async () => {
    const id = await makeClaim(direct);
    await move(id);
    const requestId = await asked(id);
    const shown = (await open(requestId)).body.signing.documents.map(
      (d: any) => d.id
    );
    await db
      .update(claimsTable)
      .set({ bankName: 'Other Bank' })
      .where(eq(claimsTable.id, id));
    expect((await sign(requestId, shown)).status).toBe(409);
    // Staff can ask for the version of now.
    expect(await statusOf(id)).toEqual({ direct_forms: 'needs_signature' });
    expect((await sign(await asked(id))).status).toBe(200);
  });
});

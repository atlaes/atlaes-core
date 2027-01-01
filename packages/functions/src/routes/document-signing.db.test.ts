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
import { desc, eq, inArray, sql } from 'drizzle-orm';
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
import { claimFilings } from '../drizzle/schema/claim-filings';
import { claimRefilings } from '../drizzle/schema/claim-refilings';
import { clientRequests } from '../drizzle/schema/client-requests';
import { documentAuthorisations } from '../drizzle/schema/document-authorisations';
import { drvRejections } from '../drizzle/schema/drv-rejections';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { correctionHolds as holdRows } from '../drizzle/schema/correction-holds';
import { correctLaterFiling } from '../services/filings/later';
import { ClaimReviewService } from '../services/claim-review';
import { ClientUpdatesService } from '../services/client-updates';
import { ClientDetailsService } from '../services/client-details-admin';
import { ClaimsApplicationService } from '../services/claims-application';
import { DirectSubmissionService } from '../services/direct-submission';
import { DrvPackDataService } from '../services/drv-pack-data-admin';
import {
  DEFAULT_POSTAL_AGENT,
  OpsSettingsService,
} from '../services/ops-settings';
import { V0901AnswersService } from '../services/v0901-answers-admin';
import { recordOrderSignature } from '../services/document-signing/store';
import * as drvPack from '../services/drv-pack/pack';
import * as directPack from '../services/drv-pack/direct-pack';
import {
  packOutOfDate,
  packsOutOfDate,
  postedByDate,
} from '../services/document-signing/pack-current';
import * as signatureTask from '../services/identity-signature-task';
import { signaturesMissing } from '../services/identity-correction-state';
import {
  endSigningOfPosted,
  openSignatureTasks,
} from '../services/paper-originals/exits';
import { runPaperOriginalsDaily } from '../services/paper-originals/daily';
import { CorrectionHoldsService } from '../services/correction-holds';
import { gprGateOf } from '../services/firm-release';
import { LawFirmService } from '../services/law-firm';
import { todayBerlin } from '../services/payout-flow/deadlines';
import { addClaimFile, dateA1002, passChecks } from '../test/review-checks';
import account from './account';
import clientUpdates from './client-updates-admin';
import correctionHolds from './correction-holds-admin';
import directAdmin from './direct-submission-admin';
import packVersions from './pack-versions-admin';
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
app.route('/api/admin/correction-holds', correctionHolds);
app.route('/api/admin/direct-submission', directAdmin);
app.route('/api/admin/client-updates', clientUpdates);
app.route('/api/admin/pack-versions', packVersions);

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
const set = (id: string, values: NewClaim) =>
  db.update(claimsTable).set(values).where(eq(claimsTable.id, id));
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

const scanOf = (
  id: string,
  paper: string,
  documentId: string,
  more: object = { note: 'Signed on paper, came by post', opened: true }
) =>
  call('case', 'POST', `/api/admin/document-signing/claims/${id}/scan`, {
    paper,
    documentId,
    ...more,
  });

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
    expect(first.map((r) => r.paper)).toEqual(['a1310', 'poa', 'reply']);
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
    expect(await rowsOf(posted)).toHaveLength(3);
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

    // Direct: with everything else the forms print. No saved postal agent
    // means the standard one.
    const answers = { v0901Answers: { foreignContributions: true } };
    const oldDirect = await makeClaim({ ...direct, ...answers }, false);
    await migrate();
    const [row, ...more] = await rowsOf(oldDirect);
    expect([row.paper, more]).toEqual(['direct_forms', []]);
    const [now] = await details(await makeClaim({ ...direct, ...answers }));
    expect({ ...row.details, postalAgent: DEFAULT_POSTAL_AGENT }).toEqual(now);
    expect(await signaturesMissing(oldDirect)).toBe(false);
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
    expect((await rowsOf(id)).map((v) => [v.paper, v.state])).toEqual([
      ['a1310', 'authorised'],
      ['poa', 'superseded'],
      ['reply', 'authorised'],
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
    const lawFirmReleasedAt = new Date();
    const id = await makeClaim({ lawFirmReleasedAt });
    await move(id);
    const requestId = await asked(id);
    expect(correctionMail).toHaveBeenCalledTimes(1);
    expect(correctionMail.mock.calls[0][1]).toMatchObject({ signOnly: true });
    expect(await claimOf(id)).toMatchObject({
      reviewStatus: 'changes_requested',
      // Held in the firm's portal, with its release date.
      lawFirmReleasedAt,
      lawFirmStoppedAt: expect.any(Date),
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

    // Back in the check by a person, the hold is not ended by itself.
    expect(await claimOf(id)).toMatchObject({
      reviewStatus: 'pending',
      lawFirmStoppedAt: expect.any(Date),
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
    const every = 'Please confirm every document.';
    for (const list of [[docs[0].id], [], ['x']]) {
      const refused = await sign(requestId, list);
      expect([refused.status, refused.body.error]).toEqual([400, every]);
    }
    const odd = [{}, { documents: [null] }, { documents: [1] }, [], 'x'];
    for (const body of odd) {
      const path = `/api/account/signing/${requestId}/confirm`;
      const r = await call('client', 'POST', path, body as object);
      expect([r.status, r.body.error], JSON.stringify(body)).toEqual([
        400,
        every,
      ]);
    }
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

describe('a posting that staff recorded, not the law firm', () => {
  const POSTED = '2026-06-15';
  const record = async (id: string) => {
    const r = await call(
      'manager',
      'POST',
      `/api/admin/client-updates/claims/${id}/submitted`,
      { submissionDate: POSTED }
    );
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await claimOf(id)).lawFirmSubmittedAt).toBeNull();
  };
  const withPack = async () => {
    const id = await makeClaim({ lawFirmReleasedAt: new Date() });
    await LawFirmService.getDownloadForFirm(
      firmId,
      id,
      who.manager.id,
      'package'
    );
    return id;
  };
  const openTasks = async (id: string) =>
    (
      await db.select().from(staffTasks).where(eq(staffTasks.claimId, id))
    ).filter(
      (t) =>
        t.status === 'open' &&
        /^(identity_signatures|pack_outdated):/.test(t.dedupeKey ?? '')
    );
  const blocked = 'The application was posted. Nothing is signed again for it.';
  /** A second application with the whole pack, being prepared. */
  const refile = async (id: string, fullPackReason: string | null) => {
    const [rejection] = await db
      .insert(drvRejections)
      .values({
        claimId: id,
        state: 'recorded',
        nextAction: 'schedule_resubmission',
      })
      .returning();
    await db
      .insert(claimRefilings)
      .values({ claimId: id, rejectionId: rejection.id, fullPackReason });
    return rejection.id;
  };

  it('nothing is signed again, and the pack stays as it is', async () => {
    const id = await withPack();
    await record(id);
    expect((await stateOf(id)).blocked).toBe(blocked);
    await move(id);
    const state = await stateOf(id);
    expect(state).toMatchObject({ blocked, allowed: { ask: false } });
    expect(await statusOf(id)).toMatchObject({ a1310: 'signed' });
    const refused = await ask(id);
    expect([refused.status, refused.body.error]).toEqual([409, blocked]);
    expect((await scanOf(id, 'a1310', await addFile(id))).status).toBe(409);
    expect((await packsOutOfDate([id])).has(id)).toBe(false);
    const again = await LawFirmService.getDownloadForFirm(
      firmId,
      id,
      who.manager.id,
      'package'
    );
    expect(again!.downloadUrl).toBeTruthy();
  });

  it('no task "Sign again", also not from the daily run', async () => {
    const id = await withPack();
    await record(id);
    await move(id);
    await openSignatureTasks();
    expect(await signatureTasks(id)).toHaveLength(0);
    expect(await openTasks(id)).toHaveLength(0);
    // The run still finds a claim that was not posted.
    const waiting = await makeClaim({ lawFirmReleasedAt: new Date() });
    await set(waiting, { currentAddressLine1: '9 Example Road' });
    await openSignatureTasks();
    expect(await openTasks(waiting)).toHaveLength(1);
  });

  it('ends what was asked before it', async () => {
    const id = await makeClaim();
    await move(id);
    const requestId = await asked(id);
    const shown = (await open(requestId)).body.signing.documents.map(
      (d: any) => d.id
    );
    expect(await openTasks(id)).toHaveLength(1);
    await record(id);
    expect(await openTasks(id)).toHaveLength(0);
    expect((await requestOf(requestId)).state).toBe('closed');
    expect((await open(requestId)).body.signing.state).toBe('outdated');
    expect((await sign(requestId, shown)).status).toBe(409);
  });

  it('the daily run ends what was left open before', async () => {
    // The date came without the services, as before this rule.
    const date = (id: string) =>
      db.execute(
        sql`update claims.claims set submission_date = ${POSTED} where id = ${id}`
      );
    const reasons = async (id: string) =>
      (await db.select().from(staffTasks).where(eq(staffTasks.claimId, id)))
        .filter((t) =>
          /^(identity_signatures|pack_outdated):/.test(t.dedupeKey ?? '')
        )
        .map((t) => [t.status, t.closeReason]);

    const signing = await makeClaim();
    await move(signing);
    const requestId = await asked(signing);
    await date(signing);
    const replacing = await withPack();
    await ClientDetailsService.update(replacing, who.manager.id, {
      currentAddressLine2: 'Flat 4',
    });
    await date(replacing);
    const notPosted = await makeClaim();
    await move(notPosted);
    const stillOpen = await asked(notPosted);
    for (const id of [signing, replacing, notPosted])
      expect(await openTasks(id)).toHaveLength(1);

    const problems: string[] = [];
    await runPaperOriginalsDaily((what) => void problems.push(what));
    expect(problems).toEqual([]);
    expect(await reasons(signing)).toEqual([
      ['done', 'The application was posted; no new signature is asked for'],
    ]);
    expect(await reasons(replacing)).toEqual([
      ['done', 'The application was posted; the pack stays as it was sent'],
    ]);
    expect((await requestOf(requestId)).state).toBe('closed');
    expect((await rowsOf(signing)).some((v) => v.state === 'waiting')).toBe(
      false
    );
    // Not posted: task and link stay.
    expect(await openTasks(notPosted)).toHaveLength(1);
    expect((await open(stillOpen)).body.signing.state).toBe('open');
    // Nothing is left for the next day.
    expect(await endSigningOfPosted()).toEqual({ ended: 0, failed: 0 });
  });

  it('a link without a task ends, too', async () => {
    const id = await makeClaim();
    await move(id);
    const requestId = await asked(id);
    await db.delete(staffTasks).where(eq(staffTasks.claimId, id));
    await set(id, { lawFirmSubmittedAt: new Date() });
    expect(await endSigningOfPosted()).toEqual({ ended: 1, failed: 0 });
    expect((await requestOf(requestId)).state).toBe('closed');
  });

  /** Review status, and the open tasks other than the two that end. */
  const besides = async (id: string) => {
    const claim = await claimOf(id);
    const tasks = await db
      .select()
      .from(staffTasks)
      .where(eq(staffTasks.claimId, id));
    return {
      review: [claim.reviewStatus, claim.reviewStatusAt],
      tasks: tasks
        .filter(
          (t) =>
            t.status === 'open' &&
            !/^(identity_signatures|pack_outdated):/.test(t.dedupeKey ?? '')
        )
        .map((t) => t.title)
        .sort(),
    };
  };
  const dateOnly = (id: string) =>
    db.execute(
      sql`update claims.claims set submission_date = ${POSTED} where id = ${id}`
    );

  it.each([
    ['saving the date', record],
    [
      'the daily run',
      async (id: string) => {
        await dateOnly(id);
        await endSigningOfPosted();
      },
    ],
  ])('ending the link does not restart the check: %s', async (_, end) => {
    for (const id of [await makeClaim(), await withPack()]) {
      await move(id);
      const requestId = await asked(id);
      const before = await besides(id);
      expect(before.review[0]).toBe('changes_requested');
      await end(id);
      expect((await requestOf(requestId)).state).toBe('closed');
      expect(await openTasks(id)).toHaveLength(0);
      expect(await besides(id)).toEqual(before);
    }
  });

  const manager = () => ({ id: who.manager.id, role: 'manager' as const });
  const held = async (id: string) =>
    (await CorrectionHoldsService.open(id, { reason: 'x' }, manager())).open!
      .id;

  it('"posted" taken back: then the check starts again', async () => {
    const id = await withPack();
    const holdId = await held(id);
    await move(id);
    await asked(id);
    const answer = (posted: boolean) =>
      CorrectionHoldsService.answer(
        id,
        {
          holdId,
          note: 'By phone',
          ...(posted
            ? { answer: 'posted' }
            : { answer: 'not_posted', copiesSetAside: true }),
        },
        manager()
      );
    await answer(true);
    expect((await claimOf(id)).reviewStatus).toBe('changes_requested');
    await answer(false);
    expect((await claimOf(id)).reviewStatus).toBe('pending');
    expect((await besides(id)).tasks).toContain('Check new application');
    expect(await openTasks(id)).toHaveLength(1);
  });

  it('the firm says "not posted": signed again and resumed', async () => {
    const id = await withPack();
    for (const role of ['passport', 'certified_id_form'])
      await addClaimFile(id, role);
    await dateA1002(id, new Date());
    const holdId = await held(id);
    await move(id);
    await asked(id);
    await record(id);
    expect((await stateOf(id)).blocked).toBe(blocked);
    const hold = await CorrectionHoldsService.answer(
      id,
      {
        holdId,
        answer: 'not_posted',
        copiesSetAside: true,
        note: 'By phone',
      },
      manager()
    );
    expect(hold.resumeBlock).not.toMatch(/posting date/);
    expect(await stateOf(id)).toMatchObject({
      blocked: null,
      allowed: { ask: true },
    });
    expect(await openTasks(id)).toHaveLength(1);
    const again = await asked(id);
    expect((await sign(again)).status).toBe(200);
    await passChecks(id, who.manager.id);
    await ClaimReviewService.approve(id, who.manager.id);
    const ready = await CorrectionHoldsService.state(id, manager());
    expect(ready.resumeBlock).toBeNull();
    await CorrectionHoldsService.resume(id, { holdId }, manager());
    expect((await claimOf(id)).lawFirmStoppedAt).toBeNull();
  });

  const answerNo = (id: string, holdId: string) =>
    CorrectionHoldsService.answer(
      id,
      { holdId, answer: 'not_posted', copiesSetAside: true, note: 'By phone' },
      manager()
    );
  const firmDownload = (id: string) =>
    LawFirmService.getDownloadForFirm(firmId, id, who.manager.id, 'package');
  /** Downloaded, held, dated by staff, "not posted", checked and resumed. */
  const resumedAfterNo = async (dated: (id: string) => Promise<unknown>) => {
    const id = await withPack();
    for (const role of ['passport', 'certified_id_form'])
      await addClaimFile(id, role);
    await dateA1002(id, new Date());
    const holdId = await held(id);
    await dated(id);
    await answerNo(id, holdId);
    await passChecks(id, who.manager.id);
    await ClaimReviewService.approve(id, who.manager.id);
    await CorrectionHoldsService.resume(id, { holdId }, manager());
    return id;
  };

  it.each([
    ['saved by staff', record],
    ['from before the audit log', dateOnly],
  ])(
    'after "not posted" and a resume the old date does not count: %s',
    async (_, dated) => {
      const id = await resumedAfterNo(dated);
      expect((await firmDownload(id))!.downloadUrl).toBeTruthy();
      await move(id);
      expect(await stateOf(id)).toMatchObject({
        blocked: null,
        allowed: { ask: true },
      });
      // As for any claim that was not posted.
      expect((await packsOutOfDate([id])).has(id)).toBe(true);
      expect(await openTasks(id)).not.toHaveLength(0);
      await expect(firmDownload(id)).rejects.toThrow(/Invalid download/);
      const requestId = await asked(id);
      await endSigningOfPosted();
      expect((await requestOf(requestId)).state).toBe('open');
      expect((await sign(requestId)).status).toBe(200);
    }
  );

  it.each([
    ['another day', '2026-06-20'],
    ['the same day', POSTED],
  ])(
    'a date saved after "not posted" counts: %s',
    async (_, submissionDate) => {
      const id = await resumedAfterNo(record);
      await move(id);
      const requestId = await asked(id);
      expect((await stateOf(id)).blocked).not.toBe(blocked);
      const r = await call(
        'manager',
        'POST',
        `/api/admin/client-updates/claims/${id}/submitted`,
        { submissionDate, reason: 'Posted now' }
      );
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect((await stateOf(id)).blocked).toBe(blocked);
      expect((await requestOf(requestId)).state).toBe('closed');
      expect((await packsOutOfDate([id])).has(id)).toBe(false);
    }
  );

  it('the first date saved after "not posted" counts, too', async () => {
    const id = await resumedAfterNo(async () => {});
    await record(id);
    await move(id);
    expect((await stateOf(id)).blocked).toBe(blocked);
  });

  const submit = (id: string, submissionDate: string) =>
    ClientUpdatesService.recordSubmission(
      id,
      { date: submissionDate, reason: 'Posted now' },
      { id: who.manager.id, email: 'manager@example.com' }
    );
  it.each<
    [string, (id: string) => Promise<unknown>, (id: string) => Promise<unknown>]
  >([
    ['another day', record, (id) => submit(id, '2026-06-20')],
    ['the same day', record, (id) => submit(id, POSTED)],
    [
      'the first date',
      async () => {},
      (id) => ClientUpdatesService.onSubmitted(id, POSTED),
    ],
    [
      'the first date, no updates for the client',
      (id) => set(id, { status: 'completed' }),
      (id) => ClientUpdatesService.onSubmitted(id, POSTED),
    ],
    [
      'the date of a second filing',
      async (id) => {
        await record(id);
        await db
          .insert(claimFilings)
          .values({ claimId: id, number: 2, filedOn: '2026-12-01' });
      },
      (id) =>
        correctLaterFiling(
          id,
          { filedOn: '2026-12-02', reason: 'Typing mistake' },
          who.manager.id
        ),
    ],
  ])(
    'a date that waited for "not posted" to be saved counts: %s',
    async (_, before, save) => {
      const id = await withPack();
      const holdId = await held(id);
      await before(id);
      let saving: Promise<unknown> = Promise.resolve();
      await db.transaction(async (tx: any) => {
        await tx
          .select({ id: claimsTable.id })
          .from(claimsTable)
          .where(eq(claimsTable.id, id))
          .for('update');
        saving = save(id);
        saving.catch(() => {});
        await vi.waitFor(
          async () => {
            const waiting = await db.execute(
              sql`select 1 from pg_stat_activity
                where datname = current_database() and wait_event_type = 'Lock'`
            );
            expect(waiting).toHaveLength(1);
          },
          { timeout: 5000, interval: 20 }
        );
        await tx
          .update(holdRows)
          .set({ firmAnswer: 'not_posted', firmAnsweredAt: new Date() })
          .where(eq(holdRows.id, holdId));
        // The times have milliseconds.
        await new Promise((r) => setTimeout(r, 5));
      });
      await saving;
      expect(await postedByDate([id])).toEqual(new Set([id]));
    }
  );

  it('a new draft of the first e-mail is no new posting date', async () => {
    const id = await resumedAfterNo(record);
    await db.insert(auditLogs).values({
      action: 'client_updates_submitted',
      resource: 'claim',
      resourceId: id,
      details: { submissionDate: POSTED, draftOnly: true },
    });
    await move(id);
    expect((await stateOf(id)).blocked).toBeNull();
  });

  it('the posting that the firm records itself always counts', async () => {
    const id = await resumedAfterNo(record);
    await set(id, { lawFirmSubmittedAt: new Date() });
    expect(await postedByDate([id])).toEqual(new Set([id]));
  });

  it('never released, a detail changes: one reason, not two', async () => {
    const id = await makeClaim();
    await record(id);
    await move(id);
    expect((await stateOf(id)).blocked).toBe(blocked);
    const { block, message } = await gprGateOf(await claimOf(id));
    expect(block).toBe('posting_recorded');
    expect(message).toMatch(/a posting date is recorded for this application/);
  });

  it('the daily run reports a claim that failed, and goes on', async () => {
    const ids = [await makeClaim(), await makeClaim()];
    for (const id of ids) {
      await move(id);
      await asked(id);
      await dateOnly(id);
    }
    const real = signatureTask.syncSignatureTask;
    const spy = vi
      .spyOn(signatureTask, 'syncSignatureTask')
      .mockImplementation(async (tx, id, actorId) => {
        if (id === ids[0]) throw new Error('Specimen failure');
        return real(tx, id, actorId);
      });
    const problems: unknown[][] = [];
    await runPaperOriginalsDaily((...p) => void problems.push(p));
    expect(problems).toEqual([
      ['Signing again of posted applications', '1 not ended, see the log'],
    ]);
    expect(await openTasks(ids[0])).toHaveLength(1);
    expect(await openTasks(ids[1])).toHaveLength(0);
    spy.mockRestore();
    expect(await endSigningOfPosted()).toEqual({ ended: 1, failed: 0 });
  });

  it('the daily run is for pension refunds only', async () => {
    const id = await makeClaim();
    await move(id);
    const requestId = await asked(id);
    await dateOnly(id);
    await set(id, { caseType: 'bav_cashout' });
    expect(await endSigningOfPosted()).toEqual({ ended: 0, failed: 0 });
    expect((await requestOf(requestId)).state).toBe('open');
  });

  it('a full second application can be signed until it is filed', async () => {
    const id = await withPack();
    await record(id);
    await move(id);
    const rejectionId = await refile(id, null);
    // The letter with enclosures needs no signature.
    expect((await stateOf(id)).blocked).toBe(blocked);
    await db
      .update(claimRefilings)
      .set({ fullPackReason: 'The office lost the first one' })
      .where(eq(claimRefilings.claimId, id));
    expect((await stateOf(id)).blocked).toBeNull();
    expect(await statusOf(id)).toMatchObject({ a1310: 'needs_signature' });
    // Answered by a second filing, whatever became of this preparation.
    await db.insert(claimFilings).values({
      claimId: id,
      number: 2,
      filedOn: '2026-12-01',
      answeredRejections: [rejectionId],
    });
    expect((await stateOf(id)).blocked).toBe(blocked);
  });

  it('many claims take no more queries than one', async () => {
    const ids = [await withPack(), await withPack(), await withPack()];
    await record(ids[0]);
    await record(ids[1]);
    for (const id of ids) await move(id);
    const queries = async (list: string[]) => {
      const spies = [vi.spyOn(db, 'select'), vi.spyOn(db, 'transaction')];
      const out = await packsOutOfDate(list);
      const n = spies.reduce((sum, s) => sum + s.mock.calls.length, 0);
      spies.forEach((s) => s.mockRestore());
      return { n, out: [...out] };
    };
    const one = await queries([ids[2]]);
    const all = await queries(ids);
    expect(all.n).toBe(one.n);
    expect(all.out).toEqual([ids[2]]);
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

  // With the flow on: paper-originals.db.test.ts.
  it('Oldenburg-Bremen signs online while the paper route is switched off', async () => {
    // Prefix 28 with an account carrier outside a treaty.
    const olb = await makeClaim({
      vsnr: '28120390S512',
      nationality: 'AU',
      currentCountry: 'AU',
    });
    await move(olb);
    expect(await statusOf(olb)).toMatchObject({ a1310: 'needs_signature' });
    const [task] = await signatureTasks(olb);
    expect(task.detail).toMatch(/sign in the account/);
    expect(task.detail).not.toMatch(/paper original/);
    expect((await ask(olb)).status).toBe(200);
  });

  it('a signed paper on file can be confirmed; a later change ends it', async () => {
    const id = await makeClaim();
    await move(id);
    const documentId = await addFile(id);
    const scan = (paper: string) => scanOf(id, paper, documentId);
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

/** The review of this lane, 31 Dec 2026: four ways round the rule. */
describe('a signature only stands on what the client signed', () => {
  const staff = () => ({ id: who.manager.id });
  const generated = async (id: string) => {
    const build = vi.spyOn(directPack, 'buildDirectSubmissionPack');
    const state = await DirectSubmissionService.generate(id, staff());
    const { client } = build.mock.calls.at(-1)![0];
    build.mockRestore();
    return { client, state };
  };
  describe('direct route: every field the forms print', () => {
    const cases: [string, (id: string) => Promise<unknown>][] = [
      [
        'a V0901 answer',
        (id) =>
          V0901AnswersService.update(id, who.manager.id, {
            foreignContributions: true,
          } as any),
      ],
      [
        'the phone',
        (id) =>
          ClientDetailsService.update(id, who.manager.id, {
            phone: '+91 20 0000000',
          }),
      ],
      ['the bank', (id) => set(id, { bankName: 'Other Bank' })],
      ['the bank city', (id) => set(id, { bankCity: 'Bonn' })],
    ];
    it.each(cases)('%s', async (_, change) => {
      const id = await makeClaim(direct);
      expect((await generated(id)).client.signaturePng).toBeTruthy();
      await change(id);
      expect(await signaturesMissing(id)).toBe(true);
      const { client, state } = await generated(id);
      expect(client.signaturePng).toBeNull();
      expect(state.pack!.signed).toBe(false);
      expect((await signatureTasks(id))[0]?.status).toBe('open');
      expect((await sign(await asked(id))).status).toBe(200);
      expect((await generated(id)).client.signaturePng).toBeTruthy();
    });

    it('the postal agent of the settings', async () => {
      const id = await makeClaim(direct);
      vi.spyOn(OpsSettingsService, 'postalAgent').mockResolvedValue({
        ...DEFAULT_POSTAL_AGENT,
        street: 'Musterstraße 2',
      });
      expect(await signaturesMissing(id)).toBe(true);
    });

    it('nothing the forms do not print', async () => {
      const id = await makeClaim(direct);
      // An answer set to what the form says anyway, a holder's name only.
      await V0901AnswersService.update(id, who.manager.id, {
        foreignContributions: false,
      } as any);
      await set(id, { passportNumber: 'X1111111', accountHolderName: 'A S' });
      expect(await signaturesMissing(id)).toBe(false);
      // The law-firm papers print neither phone nor bank.
      const firm = await makeClaim();
      await set(firm, { phone: '+91 20 0000000', bankName: 'Other Bank' });
      expect(await signaturesMissing(firm)).toBe(false);
    });
  });

  it('another route: its forms were never signed', async () => {
    const {
      handlingRoute: _r,
      lawFirmId: _f,
      lawFirmRef: _a,
      ...bank
    } = direct;
    const id = await makeClaim(bank);
    const to = (handlingRoute: 'direct' | 'law_firm') =>
      ClaimsApplicationService.setHandlingRoute(id, who.manager.id, {
        handlingRoute,
      });
    await to('direct');
    expect(await statusOf(id)).toEqual({ direct_forms: 'needs_signature' });
    expect((await generated(id)).client.signaturePng).toBeNull();
    expect((await signatureTasks(id))[0].status).toBe('open');
    expect((await sign(await asked(id))).status).toBe(200);
    expect((await generated(id)).client.signaturePng).toBeTruthy();
    // Back: these the client did sign, and nothing changed.
    await to('law_firm');
    expect(await signaturesMissing(id)).toBe(false);

    const other = await makeClaim(direct);
    await ClaimsApplicationService.setHandlingRoute(other, who.manager.id, {
      handlingRoute: 'law_firm',
    });
    expect(await statusOf(other)).toMatchObject({
      a1310: 'needs_signature',
      poa: 'needs_signature',
    });
  });

  describe('a pack that is out of date', () => {
    const download = (id: string) =>
      LawFirmService.getDownloadForFirm(firmId, id, who.manager.id, 'package');
    const posted = (id: string, date = '2026-12-30') =>
      LawFirmService.recordCaseEvent(firmId, id, who.manager.id, {
        event: 'submitted',
        date,
      });
    const detail = async (id: string) =>
      (await LawFirmService.getCaseDetailForFirm(firmId, id, {
        letters: true,
        payouts: true,
      } as any))!.claim;
    const listed = async (id: string) =>
      (
        await LawFirmService.listClaimsForFirm(firmId, { limit: 100 })
      ).claims.find((c) => c.id === id)!;
    const downloaded = async () => {
      const id = await makeClaim({
        lawFirmReleasedAt: new Date('2026-12-10T10:00:00Z'),
      });
      expect((await download(id))!.downloadUrl).toBeTruthy();
      return { id, key: (await claimOf(id)).submissionPackS3Key! };
    };

    it('the law firm can neither download nor post it, and sees it', async () => {
      const { id, key } = await downloaded();
      expect((await listed(id)).onHold).toBe(false);
      const packs = `/api/admin/pack-versions/claims/${id}`;
      const { versions } = (await call('case', 'GET', packs)).body;
      const forStaff = () =>
        call('case', 'GET', `${packs}/${versions[0].id}/file`);
      expect((await forStaff()).status).toBe(200);
      await move(id);
      const refused = await forStaff();
      expect(refused.status).toBe(409);
      expect(refused.body.error).toMatch(/out of date/);
      await expect(download(id)).rejects.toThrow(/out of date/);
      expect(await LawFirmService.fileStillOpen(firmId, id, key)).toBe(false);
      await expect(posted(id)).rejects.toThrow(/out of date/);
      expect((await claimOf(id)).lawFirmSubmittedAt).toBeNull();
      expect(await detail(id)).toMatchObject({
        onHold: true,
        dataCheck: true,
        postingOpen: false,
        download: { allowed: false },
      });
      expect((await listed(id)).onHold).toBe(true);
      // Staff have the task; the firm gets no mail (there is no sender).
      const [task] = await signatureTasks(id);
      expect(task.status).toBe('open');
      expect(task.detail).toMatch(/law firm can neither download/);

      // Changed back: the pack is right again.
      await move(id, '1 Example Road');
      expect((await download(id))!.downloadUrl).toBeTruthy();
      expect((await posted(id)).caseState).toBe('submitted');
    });

    it('also after the new paper is in, until the pack is replaced', async () => {
      const { id } = await downloaded();
      await move(id);
      expect((await scanOf(id, 'a1310', await addFile(id))).status).toBe(200);
      expect(await signaturesMissing(id)).toBe(false);
      await expect(download(id)).rejects.toThrow(/out of date/);
      await expect(posted(id)).rejects.toThrow(/out of date/);
      const tasks = async () =>
        (
          await db.select().from(staffTasks).where(eq(staffTasks.claimId, id))
        ).filter((t) => t.dedupeKey?.startsWith('pack_outdated:'));
      expect((await tasks()).map((t) => t.status)).toEqual(['open']);
      await LawFirmService.resetSubmissionPack(id, who.manager.id, 'x');
      expect((await tasks()).map((t) => t.status)).toEqual(['done']);
      // The firm had the pack: held until it answered and ATLAES approved.
      const staff = { id: who.manager.id, role: 'manager' } as never;
      const holdId = (await CorrectionHoldsService.state(id, staff)).open!.id;
      await CorrectionHoldsService.answer(
        id,
        {
          holdId,
          answer: 'not_posted',
          copiesSetAside: true,
          note: 'By phone',
        },
        staff
      );
      await passChecks(id, who.manager.id);
      await ClaimReviewService.approve(id, who.manager.id);
      await CorrectionHoldsService.resume(id, { holdId }, staff);
      expect((await download(id))!.downloadUrl).toBeTruthy();
      expect((await posted(id, todayBerlin())).caseState).toBe('submitted');
    });

    it('a changed detail that only the unsigned pages print', async () => {
      const { id } = await downloaded();
      await ClientDetailsService.update(id, who.manager.id, {
        currentAddressLine2: 'Flat 4',
      });
      expect(await signaturesMissing(id)).toBe(false);
      await expect(download(id)).rejects.toThrow(/out of date/);
    });

    it('posted before the change and not reported: staff can record it', async () => {
      const { id } = await downloaded();
      await move(id);
      const hold = (path: string, body: object) =>
        call(
          'manager',
          'POST',
          `/api/admin/correction-holds/claims/${id}/${path}`,
          body
        );
      const opened = await hold('open', { reason: 'Address changed' });
      expect(opened.status, JSON.stringify(opened.body)).toBe(200);
      const holdId = opened.body.correctionHold.open.id;
      const said = await hold('answer', {
        holdId,
        answer: 'posted',
        note: 'By phone today',
      });
      expect(said.status, JSON.stringify(said.body)).toBe(200);
      expect((await posted(id, '2026-12-20')).caseState).toBe('submitted');
    });

    it('a posted pack stays as it is', async () => {
      const { id, key } = await downloaded();
      await posted(id);
      await move(id);
      expect(await LawFirmService.fileStillOpen(firmId, id, key)).toBe(true);
      expect((await detail(id)).onHold).toBe(false);
    });

    it('direct route: neither downloaded nor recorded as sent', async () => {
      const id = await makeClaim(direct);
      await db.insert(claimDocuments).values({
        claimId: id,
        documentId: await addFile(id, 'passport.pdf'),
        documentRole: 'passport' as any,
      });
      await DirectSubmissionService.generate(id, staff());
      await DirectSubmissionService.release(id, staff());
      expect(
        (await DirectSubmissionService.downloadUrl(id, staff())).downloadUrl
      ).toBeTruthy();
      await move(id);
      await expect(
        DirectSubmissionService.downloadUrl(id, staff())
      ).rejects.toThrow(/out of date/);
      const send = (more: object = {}) =>
        call(
          'manager',
          'POST',
          `/api/admin/direct-submission/claims/${id}/dispatch`,
          {
            sender: 'Office',
            method: 'post',
            date: todayBerlin(),
            ...more,
          }
        );
      const refused = await send();
      expect(refused.status).toBe(409);
      expect(refused.body.error).toMatch(/out of date/);
      expect((await claimOf(id)).submissionDispatchedAt).toBeNull();
      // It had left the house before: a fact, recorded with a note.
      expect((await send({ sentOutdated: true })).status).toBe(400);
      const fact = await send({ sentOutdated: true, note: 'Sent at noon' });
      expect(fact.status, JSON.stringify(fact.body)).toBe(200);
      const open = (
        await db.select().from(staffTasks).where(eq(staffTasks.claimId, id))
      ).filter((t) => t.status === 'open');
      expect(open.map((t) => t.title)).toContain(
        'Sent with the old details: decide how to correct it'
      );
      expect((await signatureTasks(id)).some((t) => t.status === 'open')).toBe(
        false
      );
    });
  });

  describe('"already sent before the change" on the direct route', () => {
    const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
    const day = (n: number) => todayBerlin(daysAgo(n));
    const lastAudit = async (id: string, at: Date) => {
      const [last] = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.resourceId, id))
        .orderBy(desc(auditLogs.createdAt))
        .limit(1);
      expect(last.action).toBe('claim_client_details_updated');
      await db
        .update(auditLogs)
        .set({ createdAt: at })
        .where(eq(auditLogs.id, last.id));
    };
    const send = (id: string, date: string) =>
      call(
        'manager',
        'POST',
        `/api/admin/direct-submission/claims/${id}/dispatch`,
        {
          sender: 'Office',
          method: 'post',
          date,
          sentOutdated: true,
          note: 'Taken to the post office',
        }
      );
    /** Released ten days ago; the street changed five days ago. */
    const changed = async () => {
      const id = await makeClaim(direct);
      await db.insert(claimDocuments).values({
        claimId: id,
        documentId: await addFile(id, 'passport.pdf'),
        documentRole: 'passport' as any,
      });
      await DirectSubmissionService.generate(id, staff());
      await DirectSubmissionService.release(id, staff());
      await set(id, { directPackReleasedAt: daysAgo(10) });
      await move(id);
      await lastAudit(id, daysAgo(5));
      return id;
    };

    it('refuses a day after the change', async () => {
      const id = await changed();
      for (const n of [0, 4]) {
        const r = await send(id, day(n));
        expect(r.status).toBe(409);
        expect(r.body.error).toContain(`changed on ${day(5)}`);
      }
      // A second change does not move the day.
      await move(id, '3 Example Road');
      await lastAudit(id, daysAgo(2));
      expect((await send(id, day(3))).status).toBe(409);
      expect((await claimOf(id)).submissionDispatchedAt).toBeNull();
    });

    it('records a true earlier day, with the task', async () => {
      const id = await changed();
      // Logged earlier, but nothing the pack prints.
      await db.insert(auditLogs).values({
        userId: who.manager.id,
        action: 'claim_client_details_updated',
        resource: 'claim',
        resourceId: id,
        details: { before: { email: 'a@e2e.test' }, after: {} },
        createdAt: daysAgo(8),
      });
      const r = await send(id, day(6));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(
        (await db.select().from(staffTasks).where(eq(staffTasks.claimId, id)))
          .filter((t) => t.status === 'open')
          .map((t) => t.title)
      ).toContain('Sent with the old details: decide how to correct it');
    });

    it('asks the same when staff entered the posting date first', async () => {
      const id = await changed();
      const posted = await call(
        'manager',
        'POST',
        `/api/admin/client-updates/claims/${id}/submitted`,
        { submissionDate: day(6) }
      );
      expect(posted.status, JSON.stringify(posted.body)).toBe(200);
      expect(await packOutOfDate(id)).toBe(true);
      const dispatch = (more: object) =>
        call(
          'manager',
          'POST',
          `/api/admin/direct-submission/claims/${id}/dispatch`,
          { sender: 'Office', method: 'post', date: day(6), ...more }
        );
      const plain = await dispatch({});
      expect(plain.status).toBe(409);
      expect(plain.body.error).toMatch(/out of date/);
      expect((await dispatch({ sentOutdated: true })).status).toBe(400);
      expect((await send(id, day(4))).status).toBe(409);
      expect((await send(id, day(6))).status).toBe(200);
      const tasks = await db
        .select()
        .from(staffTasks)
        .where(eq(staffTasks.claimId, id));
      expect(
        tasks.find((t) => t.dedupeKey === `direct_sent_outdated:${id}`)
      ).toMatchObject({ status: 'open', priority: 'urgent' });
    });

    it('takes the day of the change itself', async () => {
      expect((await send(await changed(), day(5))).status).toBe(200);
    });
  });

  it("the firm's list: one check for the page, same result", async () => {
    const release = { lawFirmReleasedAt: new Date() };
    const built = async (extra: NewClaim = {}) => {
      const id = await makeClaim({ ...release, ...extra });
      await LawFirmService.getDownloadForFirm(
        firmId,
        id,
        who.manager.id,
        'package'
      );
      return id;
    };
    const current = await built();
    const moved = await built();
    await move(moved);
    const phone = await built();
    await set(phone, { phone: '+491700000000' });
    const posted = await built();
    await set(posted, {
      lawFirmSubmittedAt: new Date(),
      lawFirmSubmissionSavedAt: new Date(),
    });
    await move(posted);
    const noPack = await makeClaim(release);
    await move(noPack);
    const ids = [current, moved, phone, posted, noPack];

    const together = await packsOutOfDate(ids);
    for (const id of ids)
      expect(together.has(id), id).toBe(await packOutOfDate(id));
    expect([...together].sort()).toEqual([moved, phone, noPack].sort());

    const list = await LawFirmService.listClaimsForFirm(firmId, {
      limit: 100,
    });
    const held = (id: string) => list.claims.find((c) => c.id === id)?.onHold;
    expect(ids.map(held)).toEqual([false, true, true, false, false]);

    const queries = async (list: string[]) => {
      const spies = [vi.spyOn(db, 'select'), vi.spyOn(db, 'transaction')];
      await packsOutOfDate(list);
      const n = spies.reduce((sum, s) => sum + s.mock.calls.length, 0);
      spies.forEach((s) => s.mockRestore());
      return n;
    };
    const one = await queries([moved]);
    expect(one).toBeGreaterThan(0);
    expect(await queries(ids)).toBe(one);
  });

  describe('a scan', () => {
    it('from before the change does not count', async () => {
      const id = await makeClaim();
      const early = await addFile(id, 'early.pdf');
      await move(id);
      const r = await scanOf(id, 'a1310', early);
      expect(r.status).toBe(409);
      expect(r.body.error).toMatch(/older than the last change/);
      const between = await addFile(id, 'between.pdf');
      await move(id, '3 Example Road');
      expect((await scanOf(id, 'a1310', between)).status).toBe(409);
      expect(await signaturesMissing(id)).toBe(true);
      expect((await scanOf(id, 'a1310', await addFile(id))).status).toBe(200);
    });

    it('nor when no service reported the change', async () => {
      const id = await makeClaim();
      const early = await addFile(id, 'early.pdf');
      await set(id, { currentCity: 'Goa' });
      expect((await scanOf(id, 'a1310', early)).status).toBe(409);
      expect((await scanOf(id, 'a1310', await addFile(id))).status).toBe(200);
    });

    it('nor after a correction, with an address change on top', async () => {
      const id = await makeClaim();
      const path = `/api/admin/identity-corrections/claims/${id}`;
      const saved = await call('case', 'POST', path, {
        person: 'applicant',
        values: { firstName: 'Ashaa' },
        shown: { firstName: 'Asha' },
        reason: 'Typing error',
        evidenceDocumentId: await addFile(id, 'passport.pdf'),
      });
      const correction = saved.body.identity.history[0].id;
      const early = await addFile(id, 'early.pdf');
      await move(id);
      const confirm = (evidenceDocumentId: string, more: object = {}) =>
        call('case', 'POST', `${path}/${correction}/papers`, {
          key: 'a1310',
          evidenceDocumentId,
          note: 'Came by post',
          opened: true,
          ...more,
        });
      expect((await confirm(early)).status).toBe(400);
      expect((await scanOf(id, 'a1310', early)).status).toBe(400);
      const fresh = await addFile(id);
      expect((await confirm(fresh, { note: ' ' })).status).toBe(400);
      expect((await confirm(fresh, { opened: false })).status).toBe(400);
      const r = await confirm(fresh);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    });

    it('needs a note and "I opened it", and keeps both', async () => {
      const id = await makeClaim();
      await move(id);
      const file = await addFile(id);
      for (const more of [
        {},
        { note: 'x' },
        { opened: true },
        { note: ' ', opened: true },
      ])
        expect((await scanOf(id, 'a1310', file, more)).status).toBe(400);
      expect(await signaturesMissing(id)).toBe(true);
      await scanOf(id, 'a1310', file);
      const row = (await rowsOf(id)).find((v) => v.source === 'paper')!;
      expect(row).toMatchObject({
        note: 'Signed on paper, came by post',
        confirmedBy: who.case.id,
        documentId: file,
      });
      expect(row.confirmationText).toMatch(/^I opened the scan/);
    });
  });

  it('a number added after the signature is compared from then on', async () => {
    const id = await makeClaim({ vsnr: null });
    const vsnr = (value: string) =>
      DrvPackDataService.update(id, who.manager.id, { vsnr: value } as any);
    await vsnr('65120390S512');
    expect(await signaturesMissing(id)).toBe(false);
    await vsnr('65120390S520');
    expect(await statusOf(id)).toEqual({
      a1310: 'needs_signature',
      poa: 'signed',
      reply: 'needs_signature',
    });
    await vsnr('65120390S512');
    expect(await signaturesMissing(id)).toBe(false);
  });

  it('lists claims whose details changed between signature and deploy', async () => {
    const changed = await makeClaim({}, false);
    const mailOnly = await makeClaim({}, false);
    const filled = await makeClaim({ vsnr: null }, false);
    const switched = await makeClaim(direct, false);
    await move(changed);
    await ClientDetailsService.update(mailOnly, who.manager.id, {
      phone: '+91 20 0000000',
    });
    await DrvPackDataService.update(filled, who.manager.id, {
      vsnr: '65120390S512',
    } as any);
    await db.insert(auditLogs).values({
      userId: who.manager.id,
      action: 'claim_handling_route_updated',
      resource: 'claim',
      resourceId: switched,
      details: { previousRoute: 'law_firm', handlingRoute: 'direct' },
    });
    // The list compares milliseconds: the changes must be older than the
    // versions that the migration creates.
    await new Promise((done) => setTimeout(done, 20));
    const file = new URL(
      '../drizzle/migrations/0124_document_authorisations.sql',
      import.meta.url
    );
    for (const part of readFileSync(file, 'utf8').split(
      '--> statement-breakpoint'
    ))
      await db.execute(sql.raw(part));
    // Nobody is asked by itself.
    expect(await signaturesMissing(changed)).toBe(false);
    expect(await signatureTasks(changed)).toHaveLength(0);

    const path = '/api/admin/document-signing/changed-after-signing';
    const mine = async () =>
      (await call('case', 'GET', path)).body.claims.filter((c: any) =>
        [changed, mailOnly, filled, switched].includes(c.claimId)
      );
    expect(await mine()).toEqual([
      expect.objectContaining({
        claimId: changed,
        reason: 'details',
        documents: ['A1310 payment form'],
      }),
      expect.objectContaining({ claimId: switched, reason: 'route' }),
    ]);
    expect((await call('caller', 'GET', path)).status).toBe(403);
    // A change after the deploy is not one of them, and a checked one goes.
    const later = await makeClaim();
    await move(later);
    // One whose posting staff recorded is not on the list.
    const day = (d: string | null) =>
      db.execute(
        sql`update claims.claims set submission_date = ${d} where id = ${changed}`
      );
    await day('2026-06-15');
    expect((await mine()).map((c: any) => c.claimId)).toEqual([switched]);
    await day(null);
    const looked = (note: string) =>
      call(
        'case',
        'POST',
        `/api/admin/document-signing/claims/${changed}/checked`,
        { note }
      );
    expect((await looked('')).status).toBe(400);
    expect((await looked('Typing error only')).status).toBe(200);
    expect((await mine()).map((c: any) => c.claimId)).toEqual([switched]);
  });
});

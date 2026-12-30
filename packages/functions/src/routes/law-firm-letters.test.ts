import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Hono } from 'hono';
import postgres from 'postgres';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from '../drizzle/schema';
import {
  users,
  profiles,
  lawFirms,
  lawFirmMembers,
} from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';
import lawFirmLetters, { adminLetters } from './law-firm-letters';
import { AuthService } from '../utils/auth';
import { deps, LawFirmLettersService } from '../services/law-firm-letters';
import { ClientUpdatesService } from '../services/client-updates';
import {
  SPECIMEN_LETTERS,
  specimenLetterPdf,
} from '../services/law-firm-letters/specimens';
import { E2eCleanupService } from '../services/e2e-cleanup';

// Return channel against a real database (migration 0029). OCR and the S3
// read are replaced through `deps`; letters are generated specimens.
//   pnpm vitest run src/routes/law-firm-letters.test.ts
const TEST_DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://vbl_user:vbl_password@localhost:5432/vbl_development';

let testClient: ReturnType<typeof postgres>;
let testDb: ReturnType<typeof drizzle>;
let app: Hono;

const stamp = Date.now();
const created = {
  userIds: [] as string[],
  firmIds: [] as string[],
  claimIds: [] as string[],
};

// Mocked OCR: the specimen text keyed by file name; "unreadable" fails.
const ocrTexts = new Map<string, string>();
const realDeps = { ...deps };

async function makeUser(role: string, email: string, mfa = true) {
  const [user] = await testDb
    .insert(users)
    .values({ email, emailVerified: true, authProvider: 'magic_link', role })
    .returning();
  await testDb
    .insert(profiles)
    .values({ userId: user.id, firstName: 'Test', lastName: role });
  created.userIds.push(user.id);
  const token = AuthService.generateTokens({
    userId: user.id,
    email: user.email,
    emailVerified: true,
    role,
    ...(mfa ? { mfa: Math.floor(Date.now() / 1000) } : {}),
  }).accessToken;
  return { user, token };
}

async function makeFirm(name: string) {
  const [firm] = await testDb
    .insert(lawFirms)
    .values({ name, active: true })
    .returning();
  created.firmIds.push(firm.id);
  return firm;
}

async function makeClaim(
  ownerId: string,
  overrides: Partial<typeof claimsTable.$inferInsert>
) {
  const [claim] = await testDb
    .insert(claimsTable)
    .values({
      userId: ownerId,
      status: 'submitted',
      workflowState: 'submitted',
      caseType: 'drv_refund',
      handlingRoute: 'law_firm',
      lawFirmCaseState: 'new',
      lawFirmAssignedAt: new Date(),
      lawFirmReleasedAt: new Date(),
      submittedAt: new Date(),
      ...overrides,
    })
    .returning();
  created.claimIds.push(claim.id);
  return claim;
}

function request(
  method: string,
  path: string,
  token: string,
  body?: object | FormData
) {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'x-forwarded-for': '203.0.113.24',
  };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, {
    method,
    headers,
    body: payload,
  });
}

async function letterForm(
  key: keyof typeof SPECIMEN_LETTERS | null,
  fileName?: string
) {
  const text = key ? SPECIMEN_LETTERS[key].text : `unreadable ${stamp}`;
  const name = fileName ?? (key ? SPECIMEN_LETTERS[key].fileName : 'x.pdf');
  if (key) ocrTexts.set(name, text);
  const bytes = await specimenLetterPdf(`${text}\n${name} ${stamp}`);
  const form = new FormData();
  form.append(
    'file',
    new File([bytes], name, { type: 'application/pdf' }) as unknown as Blob
  );
  return form;
}

const upload = async (
  token: string,
  key: keyof typeof SPECIMEN_LETTERS | null,
  fileName?: string
) =>
  request(
    'POST',
    '/api/law-firm/letters',
    token,
    await letterForm(key, fileName)
  );

/** What ATLAES has of an uploaded file; the firm only gets a receipt. */
async function letterNamed(fileName: string) {
  const rows =
    await testClient`SELECT l.id FROM claims.law_firm_letters l JOIN shared.law_firms f ON f.id = l.law_firm_id WHERE l.file_name = ${fileName} AND f.name LIKE ${`%${stamp}`}`;
  expect(rows).toHaveLength(1);
  return LawFirmLettersService.getAdmin(rows[0].id);
}

/** A German reader read the original: the letter can be closed. */
const readOriginal = async (id: string, token: string) => {
  const res = await request(
    'POST',
    `/api/admin/letters/${id}/original-checked`,
    token,
    { outcome: 'checked', note: 'Read the original' }
  );
  expect(res.status).toBe(200);
};

describe('Return channel', () => {
  let firmA: typeof lawFirms.$inferSelect;
  let firmB: typeof lawFirms.$inferSelect;
  let memberA: Awaited<ReturnType<typeof makeUser>>;
  let memberB: Awaited<ReturnType<typeof makeUser>>;
  let adminUser: Awaited<ReturnType<typeof makeUser>>;
  let claimant: Awaited<ReturnType<typeof makeUser>>;
  let sharma: typeof claimsTable.$inferSelect;
  let okafor: typeof claimsTable.$inferSelect;
  let sharmaFirmB: typeof claimsTable.$inferSelect;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.MISTRAL_API_KEY;
    testClient = postgres(TEST_DATABASE_URL, { max: 5 });
    testDb = drizzle(testClient, { schema });
    app = new Hono();
    app.route('/api/law-firm/letters', lawFirmLetters);
    app.route('/api/admin/letters', adminLetters);

    deps.ocr = async ({ name }) => {
      const text = ocrTexts.get(name);
      if (!text) throw new Error('OCR returned no readable text');
      return text;
    };

    firmA = await makeFirm(`Letters Firm A ${stamp}`);
    firmB = await makeFirm(`Letters Firm B ${stamp}`);
    memberA = await makeUser('law_firm', `test-letters-a-${stamp}@example.com`);
    memberB = await makeUser('law_firm', `test-letters-b-${stamp}@example.com`);
    adminUser = await makeUser(
      'admin',
      `test-letters-admin-${stamp}@example.com`
    );
    claimant = await makeUser(
      'user',
      `test-letters-client-${stamp}@example.com`
    );
    await testDb.insert(lawFirmMembers).values([
      { lawFirmId: firmA.id, userId: memberA.user.id, role: 'member' },
      { lawFirmId: firmB.id, userId: memberB.user.id, role: 'member' },
    ]);

    sharma = await makeClaim(claimant.user.id, {
      lawFirmId: firmA.id,
      firstName: 'Anita',
      lastName: 'Sharma',
      vsnr: '10 140388 S 501',
      lawFirmRef: '06152-26',
    });
    okafor = await makeClaim(claimant.user.id, {
      lawFirmId: firmA.id,
      firstName: 'Joseph',
      lastName: 'Okafor',
      vsnr: '45020790O213',
    });
    // Same person data at another firm: never a candidate for firm A.
    sharmaFirmB = await makeClaim(claimant.user.id, {
      lawFirmId: firmB.id,
      firstName: 'Anita',
      lastName: 'Sharma',
      vsnr: '10 140388 S 501',
    });
  });

  afterAll(async () => {
    Object.assign(deps, realDeps);
    try {
      for (const firmId of created.firmIds) {
        await testClient`DELETE FROM claims.law_firm_letters WHERE law_firm_id = ${firmId}::uuid`;
      }
      for (const claimId of created.claimIds) {
        await testClient`DELETE FROM claims.client_update_tasks WHERE claim_id = ${claimId}::uuid`;
        await testClient`DELETE FROM claims.payout_decisions WHERE claim_id = ${claimId}::uuid`;
        await testClient`DELETE FROM claims.claim_correspondence WHERE claim_id = ${claimId}::uuid`;
        await testClient`DELETE FROM claims.claim_documents WHERE claim_id = ${claimId}::uuid`;
        await testClient`DELETE FROM claims.claims WHERE id = ${claimId}::uuid`;
      }
      for (const userId of created.userIds) {
        await testClient`DELETE FROM shared.law_firm_members WHERE user_id = ${userId}::uuid`;
      }
      for (const userId of created.userIds) {
        await testClient`DELETE FROM shared.audit_logs WHERE user_id = ${userId}::uuid`;
        await testClient`DELETE FROM shared.documents WHERE user_id = ${userId}::uuid`;
        await testClient`DELETE FROM shared.profiles WHERE user_id = ${userId}::uuid`;
        await testClient`DELETE FROM shared.users WHERE id = ${userId}::uuid`;
      }
      for (const firmId of created.firmIds) {
        await testClient`DELETE FROM shared.law_firms WHERE id = ${firmId}::uuid`;
      }
    } finally {
      await testClient.end();
    }
  });

  let matchedId: string;
  let nameOnlyId: string;
  let unreadableId: string;

  describe('portal upload', () => {
    it('needs a firm membership and a fresh second factor', async () => {
      expect((await upload(adminUser.token, 'other')).status).toBe(403);
      const stale = await makeUser(
        'law_firm',
        `test-letters-stale-${stamp}@example.com`,
        false
      );
      await testDb
        .insert(lawFirmMembers)
        .values({ lawFirmId: firmA.id, userId: stale.user.id, role: 'member' });
      expect((await upload(stale.token, 'other')).status).toBe(403);
    });

    it('rejects other file types', async () => {
      const form = new FormData();
      form.append(
        'file',
        new File(['x'], 'letter.txt', { type: 'text/plain' }) as unknown as Blob
      );
      const res = await request(
        'POST',
        '/api/law-firm/letters',
        memberA.token,
        form
      );
      expect(res.status).toBe(400);
    });

    it('VSNR + name of one case → filed to the case', async () => {
      const res = await upload(memberA.token, 'refundDecision');
      expect(res.status).toBe(201);
      // A receipt, and nothing of what the letter was read as.
      expect(await res.json()).toEqual({
        success: true,
        duplicate: false,
        receivedAt: expect.any(String),
      });
      const seen = await letterNamed(SPECIMEN_LETTERS.refundDecision.fileName);
      expect(seen).toMatchObject({
        status: 'matched',
        letterType: 'refund_decision',
        case: { claimId: sharma.id, name: 'Anita Sharma' },
      });
      matchedId = seen.id;

      const [letter] =
        await testClient`SELECT * FROM claims.law_firm_letters WHERE id = ${matchedId}::uuid`;
      expect(letter.match_method).toBe('az_vsnr'); // both are on the letter
      expect(letter.next_step_status).toBe('pending');
      expect(letter.extracted.vsnr).toEqual(['10140388S501']);

      const corr =
        await testClient`SELECT * FROM claims.claim_correspondence WHERE claim_id = ${sharma.id}::uuid`;
      expect(corr).toHaveLength(1);
      expect(corr[0]).toMatchObject({
        source: 'return_channel',
        direction: 'provider_in',
        document_id: letter.document_id,
      });
      const events =
        await testClient`SELECT metadata FROM claims.claim_workflow_states WHERE claim_id = ${sharma.id}::uuid`;
      expect(events.map((e) => e.metadata.event)).toContain(
        'drv_letter_received'
      );
      const audit =
        await testClient`SELECT ip_address FROM shared.audit_logs WHERE action = 'law_firm_letter_uploaded' AND resource_id = ${matchedId}::uuid`;
      expect(audit).toHaveLength(1);
      expect(String(audit[0].ip_address)).toContain('203.0.113.24');
    });

    it('the same file twice is not stored again', async () => {
      const res = await upload(memberA.token, 'refundDecision');
      expect(res.status).toBe(200);
      const first = await LawFirmLettersService.getAdmin(matchedId);
      expect(await res.json()).toEqual({
        success: true,
        duplicate: true,
        receivedAt: first.createdAt,
      });
    });

    it('a name alone goes to the queue, never to the case', async () => {
      await upload(memberA.token, 'nameOnly');
      const seen = await letterNamed(SPECIMEN_LETTERS.nameOnly.fileName);
      expect(seen).toMatchObject({
        status: 'needs_review',
        matchReason: 'name_only',
        case: null,
      });
      nameOnlyId = seen.id;
      const [row] =
        await testClient`SELECT candidate_claim_ids, correspondence_id FROM claims.law_firm_letters WHERE id = ${nameOnlyId}::uuid`;
      // Firm B's Sharma is not a candidate for firm A's letter.
      expect(row.candidate_claim_ids).toEqual([sharma.id]);
      expect(row.correspondence_id).toBeNull();
    });

    it('OCR failure keeps the file and asks for review', async () => {
      const res = await upload(memberA.token, null, 'unreadable-scan.pdf');
      expect(res.status).toBe(201);
      const seen = await letterNamed('unreadable-scan.pdf');
      expect(seen).toMatchObject({
        status: 'needs_review',
        matchReason: 'ocr_failed',
      });
      unreadableId = seen.id;
    });

    it('a failure while matching is ATLAES’s, the firm still gets its receipt', async () => {
      // Text that breaks the reading after the file is stored.
      const read = deps.ocr;
      deps.ocr = async () =>
        ({
          slice: () => 'text',
          toString: () => {
            throw new Error('cannot be read');
          },
        }) as unknown as string;
      try {
        const res = await upload(memberA.token, null, 'breaks-reading.pdf');
        expect(res.status).toBe(201);
      } finally {
        deps.ocr = read;
      }
      expect(await letterNamed('breaks-reading.pdf')).toMatchObject({
        status: 'needs_review',
        case: null,
      });
    });

    it('has no list of uploads', async () => {
      await upload(memberB.token, 'documentRequest', 'firm-b-letter.pdf');
      const res = await request('GET', '/api/law-firm/letters', memberA.token);
      expect(res.status).toBe(404);
      expect(await res.text()).not.toMatch(/Sharma|06152|nameOnly/);
      // Firm B's letter names Okafor, who is not firm B's client.
      expect((await letterNamed('firm-b-letter.pdf')).status).toBe(
        'needs_review'
      );
    });

    it('twelve letters, one sent again: all are in the queue once', async () => {
      const names = Array.from({ length: 12 }, (_, i) => `batch-${i + 1}.pdf`);
      const forms = await Promise.all(names.map((n) => letterForm(null, n)));
      const send = (form: FormData) =>
        request('POST', '/api/law-firm/letters', memberA.token, form);
      const copy = (form: FormData) => {
        const again = new FormData();
        again.append('file', form.get('file') as Blob);
        return again;
      };
      // The last one is sent twice at the same moment: the first try looked
      // failed while the server was still reading it.
      const all = await Promise.all([
        ...forms.map((f) => send(copy(f))),
        send(copy(forms[11])),
      ]);
      expect(all.map((r) => r.status).sort()).toEqual([
        200,
        ...Array(12).fill(201),
      ]);
      const rows =
        await testClient`SELECT file_name FROM claims.law_firm_letters WHERE law_firm_id = ${firmA.id}::uuid AND file_name LIKE 'batch-%'`;
      expect(rows.map((r) => r.file_name).sort()).toEqual([...names].sort());
      const docs =
        await testClient`SELECT id FROM shared.documents WHERE user_id = ${memberA.user.id}::uuid AND file_name = 'batch-12.pdf'`;
      expect(docs).toHaveLength(1);
    });
  });

  describe('admin needs attention', () => {
    it('is admin-only', async () => {
      expect(
        (await request('GET', '/api/admin/letters', memberA.token)).status
      ).toBe(403);
    });

    it('counts and lists letters waiting for a human', async () => {
      const count = await (
        await request('GET', '/api/admin/letters/count', adminUser.token)
      ).json();
      expect(count.attention).toBeGreaterThanOrEqual(4);
      const list = await (
        await request('GET', '/api/admin/letters', adminUser.token)
      ).json();
      const ids = list.letters.map((l: { id: string }) => l.id);
      expect(ids).toEqual(
        expect.arrayContaining([matchedId, nameOnlyId, unreadableId])
      );
      const nameOnly = list.letters.find(
        (l: { id: string }) => l.id === nameOnlyId
      );
      expect(nameOnly.candidates[0]).toMatchObject({ claimId: sharma.id });
      expect(nameOnly.firm.name).toBe(firmA.name);
    });

    it('finds only cases of the letter’s firm', async () => {
      const res = await (
        await request(
          'GET',
          `/api/admin/letters/${nameOnlyId}/cases?q=sharma`,
          adminUser.token
        )
      ).json();
      expect(res.cases.map((c: { claimId: string }) => c.claimId)).toEqual([
        sharma.id,
      ]);
      const assignOther = await request(
        'POST',
        `/api/admin/letters/${nameOnlyId}/assign`,
        adminUser.token,
        { claimId: sharmaFirmB.id }
      );
      expect(assignOther.status).toBe(404);
    });

    it('ATLAES confirms the name-only letter on the case', async () => {
      const res = await request(
        'POST',
        `/api/admin/letters/${nameOnlyId}/assign`,
        adminUser.token,
        { claimId: sharma.id, note: 'Checked against the file' }
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.letter).toMatchObject({
        status: 'resolved',
        matchMethod: 'admin',
        nextStepStatus: 'pending',
        case: { claimId: sharma.id },
      });
      const corr =
        await testClient`SELECT id FROM claims.claim_correspondence WHERE claim_id = ${sharma.id}::uuid`;
      expect(corr).toHaveLength(2);
    });

    it('moves a wrong match to the right case', async () => {
      const res = await request(
        'POST',
        `/api/admin/letters/${nameOnlyId}/assign`,
        adminUser.token,
        { claimId: okafor.id }
      );
      expect(res.status).toBe(200);
      const left =
        await testClient`SELECT id FROM claims.claim_correspondence WHERE claim_id = ${sharma.id}::uuid`;
      expect(left).toHaveLength(1);
      const moved =
        await testClient`SELECT id FROM claims.claim_correspondence WHERE claim_id = ${okafor.id}::uuid`;
      expect(moved).toHaveLength(1);
      const note =
        await testClient`SELECT metadata FROM claims.claim_workflow_states WHERE claim_id = ${sharma.id}::uuid AND metadata->>'type' = 'admin_note'`;
      expect(note).toHaveLength(1);
    });

    it('dismisses an unreadable letter with a note', async () => {
      expect(
        (
          await request(
            'POST',
            `/api/admin/letters/${unreadableId}/dismiss`,
            adminUser.token,
            {}
          )
        ).status
      ).toBe(400);
      const res = await request(
        'POST',
        `/api/admin/letters/${unreadableId}/dismiss`,
        adminUser.token,
        { note: 'Blank page' }
      );
      expect((await res.json()).letter.status).toBe('dismissed');
    });

    it('notify client: logs the info request and drafts the E2A update', async () => {
      await readOriginal(nameOnlyId, adminUser.token);
      const res = await request(
        'POST',
        `/api/admin/letters/${nameOnlyId}/complete`,
        adminUser.token,
        {
          action: 'notify_client',
          customerAction: 'Upload a copy of your passport',
          customerActionDue: '2026-11-15',
          infoRequestSource: 'customer',
        }
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.result.template).toBe('E2A');
      // The client's due date, not the date of the letter (5 Oct 2026).
      const [draft] =
        await testClient`SELECT draft_body FROM claims.client_update_tasks WHERE id = ${body.result.taskId}::uuid`;
      expect(draft.draft_body).toContain('by 15 November 2026');
      expect(draft.draft_body).not.toContain('5 October 2026');
      expect(body.letter).toMatchObject({
        nextStepStatus: 'done',
        nextStepAction: 'notify_client',
      });
      const again = await request(
        'POST',
        `/api/admin/letters/${nameOnlyId}/complete`,
        adminUser.token,
        { action: 'mark_handled', note: 'twice' }
      );
      expect(again.status).toBe(409);
    });

    it('record decision: hands the Bescheid to the payout flow', async () => {
      await readOriginal(matchedId, adminUser.token);
      deps.download = async () =>
        Buffer.from(
          await specimenLetterPdf(SPECIMEN_LETTERS.refundDecision.text)
        );
      // No extraction in tests: staff have to confirm what the letter is.
      const unconfirmed = await request(
        'POST',
        `/api/admin/letters/${matchedId}/complete`,
        adminUser.token,
        { action: 'record_decision', receivedAt: '2026-10-05' }
      );
      expect(unconfirmed.status).toBe(409);
      expect((await unconfirmed.json()).code).toBe('decision_type_unconfirmed');
      const res = await request(
        'POST',
        `/api/admin/letters/${matchedId}/complete`,
        adminUser.token,
        {
          action: 'record_decision',
          receivedAt: '2026-10-05',
          confirmRefundDecision: true,
        }
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.result.decisionId).toBeTruthy();
      const [decision] =
        await testClient`SELECT received_at, claim_id FROM claims.payout_decisions WHERE id = ${body.result.decisionId}::uuid`;
      expect(decision.claim_id).toBe(sharma.id);
      expect(String(decision.received_at)).toContain('2026-10-05');
      // Internal until checked, and the letter itself, not a copy of it.
      const [stored] = await testClient`
        SELECT d.published_at, d.document_id, l.document_id AS letter_document
        FROM claims.payout_decisions d, claims.law_firm_letters l
        WHERE d.id = ${body.result.decisionId}::uuid
          AND l.id = ${matchedId}::uuid`;
      expect(stored.published_at).toBeNull();
      expect(stored.document_id).toBe(stored.letter_document);
    });

    it('leaves the queue once handled', async () => {
      const list = await (
        await request('GET', '/api/admin/letters', adminUser.token)
      ).json();
      const ids = list.letters.map((l: { id: string }) => l.id);
      expect(ids).not.toContain(matchedId);
      expect(ids).not.toContain(nameOnlyId);
      expect(ids).not.toContain(unreadableId);
      const handled = await (
        await request('GET', '/api/admin/letters?view=handled', adminUser.token)
      ).json();
      expect(handled.letters.map((l: { id: string }) => l.id)).toEqual(
        expect.arrayContaining([matchedId, nameOnlyId, unreadableId])
      );
    });
  });

  describe('launch fixes (wrong case, wrong date, wrong type)', () => {
    let owner: Awaited<ReturnType<typeof makeUser>>;
    beforeAll(async () => {
      owner = await makeUser('user', `test-letters-fix-${stamp}@example.com`);
    });
    const letterText = async (text: string, name: string) => {
      ocrTexts.set(name, text);
      const form = new FormData();
      form.append(
        'file',
        new File([await specimenLetterPdf(`${text}\n${name} ${stamp}`)], name, {
          type: 'application/pdf',
        }) as unknown as Blob
      );
      await request('POST', '/api/law-firm/letters', memberA.token, form);
      return letterNamed(name);
    };
    const complete = (id: string, body: object) =>
      request(
        'POST',
        `/api/admin/letters/${id}/complete`,
        adminUser.token,
        body
      );
    const decisionsOf = (claimId: string) =>
      testClient`SELECT id FROM claims.payout_decisions WHERE claim_id = ${claimId}::uuid`;

    it('another person’s name on the letter keeps it out of the case', async () => {
      const c = await makeClaim(owner.user.id, {
        lawFirmId: firmA.id,
        firstName: 'Lena',
        lastName: 'Ivanova',
        vsnr: '14010190I512',
        lawFirmRef: '07777-26',
      });
      const letter = await letterText(
        'Herrn\nPeter Completely-Other\nIhr Zeichen: 07777-26\nAllgemeine Information.',
        'fix-other-name.pdf'
      );
      expect(letter).toMatchObject({
        status: 'needs_review',
        matchReason: 'name_conflict',
        case: null,
      });
      const [row] =
        await testClient`SELECT candidate_claim_ids FROM claims.law_firm_letters WHERE id = ${letter.id}::uuid`;
      expect(row.candidate_claim_ids).toEqual([c.id]);
    });

    it('never files to a case of another service', async () => {
      await makeClaim(owner.user.id, {
        lawFirmId: firmA.id,
        caseType: 'bav_cashout',
        firstName: 'Greta',
        lastName: 'Lindqvist',
        vsnr: '14010190L513',
        lawFirmRef: '07778-26',
      });
      const letter = await letterText(
        'Frau\nGreta Lindqvist\nIhr Zeichen: 07778-26\nVSNR 14010190L513',
        'fix-bav.pdf'
      );
      expect(letter).toMatchObject({
        status: 'needs_review',
        matchReason: 'none',
      });
    });

    it('notify client without a due date leaves a placeholder and cannot be sent', async () => {
      const c = await makeClaim(owner.user.id, {
        lawFirmId: firmA.id,
        firstName: 'Omar',
        lastName: 'Haddad',
        vsnr: '14010190H514',
      });
      const letter = await letterText(
        'Herrn\nOmar Haddad\nVSNR 14010190H514\nDatum: 14.09.2026\nBitte senden Sie uns eine Kopie.',
        'fix-no-due.pdf'
      );
      expect(letter.case?.claimId).toBe(c.id);
      await readOriginal(letter.id, adminUser.token);
      const res = await complete(letter.id, {
        action: 'notify_client',
        customerAction: 'Upload a copy of your passport',
        infoRequestSource: 'customer',
      });
      expect(res.status).toBe(200);
      const { result } = await res.json();
      const task = (await ClientUpdatesService.getTask(result.taskId))!;
      expect(task.unresolvedPlaceholders).toContain('customerActionDate');
      expect(task.draftBody).not.toContain('14 September 2026');
      // Every other gap filled: the missing date alone still blocks sending.
      const edited = await ClientUpdatesService.updateTaskDraft(
        task.id,
        {
          variables: {
            documentOrDetail: 'a passport copy',
            plainEnglishReason: 'check your identity',
            pensionOffice: 'DRV Bund',
          },
        },
        { id: adminUser.user.id, email: adminUser.user.email }
      );
      expect(edited.unresolvedPlaceholders).toEqual(['customerActionDate']);
      const sent = await ClientUpdatesService.sendTask(task.id, {
        id: adminUser.user.id,
        email: adminUser.user.email,
      });
      expect(sent.sent).toBe(false);
      expect(sent.problems).toContain('Unresolved placeholder in the draft');
    });

    it('a rejection cannot be recorded as a refund decision, confirmed or not', async () => {
      const c = await makeClaim(owner.user.id, {
        lawFirmId: firmA.id,
        firstName: 'Mary',
        lastName: 'Banda',
        vsnr: '12010190B512',
      });
      const letter = await letterText(
        'Frau\nMary Banda\nVSNR 12010190B512\nIhr Antrag auf Beitragserstattung wird abgelehnt.',
        'fix-rejection.pdf'
      );
      expect(letter.letterType).toBe('rejection');
      await readOriginal(letter.id, adminUser.token);
      const res = await complete(letter.id, {
        action: 'record_decision',
        confirmRefundDecision: true,
      });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        code: 'not_a_refund_decision',
        error: expect.stringContaining('Mark handled'),
      });
      expect(await decisionsOf(c.id)).toHaveLength(0);
      const [row] =
        await testClient`SELECT next_step_status FROM claims.law_firm_letters WHERE id = ${letter.id}::uuid`;
      expect(row.next_step_status).toBe('pending');

      // The separate override, with the reason, records it after all.
      const short = await complete(letter.id, {
        action: 'record_decision',
        decisionTypeOverride: ' ',
      });
      expect(short.status).toBe(400);
      const reason = 'The letter grants the refund, see page 2';
      const forced = await complete(letter.id, {
        action: 'record_decision',
        decisionTypeOverride: reason,
      });
      expect(forced.status).toBe(200);
      expect(await decisionsOf(c.id)).toHaveLength(1);
      const [log] =
        await testClient`SELECT details FROM shared.audit_logs WHERE resource_id = ${c.id} AND action = 'decision_type_overridden'`;
      expect(log.details).toMatchObject({ reason, letterType: 'rejection' });
    });

    it('extraction saying "not a refund decision" blocks it and stores nothing', async () => {
      const c = await makeClaim(owner.user.id, {
        lawFirmId: firmA.id,
        firstName: 'Nils',
        lastName: 'Verhoeven',
        vsnr: '12010190V515',
      });
      const text =
        'Herrn\nNils Verhoeven\nVSNR 12010190V515\nWir haben Ihre Unterlagen erhalten.';
      const letter = await letterText(text, 'fix-receipt.pdf');
      expect(letter.letterType).toBe('other');
      await readOriginal(letter.id, adminUser.token);
      deps.download = async () => Buffer.from(await specimenLetterPdf(text));
      // Not read as a decision: staff have to confirm first …
      const first = await complete(letter.id, { action: 'record_decision' });
      expect((await first.json()).code).toBe('decision_type_unconfirmed');

      // … and the extraction still has the last word.
      process.env.MISTRAL_API_KEY = 'test-key';
      const json = (body: object) =>
        new Response(JSON.stringify(body), { status: 200 });
      const spy = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (url) =>
          String(url).includes('/ocr')
            ? json({ pages: [{ markdown: text }] })
            : json({
                choices: [
                  { message: { content: '{"isRefundDecision": false}' } },
                ],
              })
        );
      try {
        const res = await complete(letter.id, {
          action: 'record_decision',
          confirmRefundDecision: true,
        });
        expect(spy).toHaveBeenCalled();
        expect(res.status).toBe(409);
        expect((await res.json()).code).toBe('not_a_refund_decision');
      } finally {
        spy.mockRestore();
        delete process.env.MISTRAL_API_KEY;
      }
      expect(await decisionsOf(c.id)).toHaveLength(0);
      expect(
        await testClient`SELECT id FROM claims.claim_documents WHERE claim_id = ${c.id}::uuid`
      ).toHaveLength(0);
    });
  });

  describe('e2e cleanup', () => {
    it('removes letters a test firm user uploaded, with their filing', async () => {
      const e2eEmail = `letters-${stamp}@e2e.test`;
      const e2eMember = await makeUser('law_firm', e2eEmail);
      await testDb.insert(lawFirmMembers).values({
        lawFirmId: firmA.id,
        userId: e2eMember.user.id,
        role: 'member',
      });
      await upload(e2eMember.token, 'documentRequest', 'e2e-okafor.pdf');
      // Okafor's VSNR + name → filed to a (non-test) case.
      const filed = await letterNamed('e2e-okafor.pdf');
      expect(filed.status).toBe('matched');
      const letterId = filed.id;

      const result = await E2eCleanupService.cleanup({ emails: [e2eEmail] });
      expect(result.lawFirmLetters).toBe(1);
      expect(result.users).toBe(1);
      const rows =
        await testClient`SELECT id FROM claims.law_firm_letters WHERE id = ${letterId}::uuid`;
      expect(rows).toHaveLength(0);
      // Only the letter ATLAES moved there earlier stays on the case.
      const corr =
        await testClient`SELECT id FROM claims.claim_correspondence WHERE claim_id = ${okafor.id}::uuid`;
      expect(corr).toHaveLength(1);
      created.userIds = created.userIds.filter(
        (id) => id !== e2eMember.user.id
      );
    });
  });
});

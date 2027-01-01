import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { Hono } from 'hono';
import postgres from 'postgres';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from '../drizzle/schema';
import {
  auditLogs,
  documents,
  lawFirmMembers,
  lawFirms,
  profiles,
  users,
  LAW_FIRM_RIGHTS,
  type LawFirmRight,
} from '../drizzle/schema/shared';
import {
  claimCorrespondence,
  claimsTable,
  claimWorkflowStates,
} from '../drizzle/schema/claims';
import { lawFirmLetters as letterRows } from '../drizzle/schema/law-firm-letters';
import {
  statementImports,
  statementLayouts,
  statementLines,
} from '../drizzle/schema/payout-queue';
import lawFirm from './law-firm';
import lawFirmLetters from './law-firm-letters';
import { lawFirmPayouts } from './law-firm-payouts';
import admin from './admin';
import { listOwnDocuments } from '../services/own-documents';
import { AuthService } from '../utils/auth';
import { addDaysIso } from '../services/payout-flow/deadlines';
import {
  confirmLayout,
  trustFiles,
} from '../services/statement-import/test-layout';

// Rights per person in the law-firm portal (migration 0064).
//   pnpm vitest run src/routes/law-firm-rights.test.ts
const TEST_DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://vbl_user:vbl_password@localhost:5432/vbl_development';

const stamp = Date.now();
const IBAN = 'DE89370400440532013000';
let client: ReturnType<typeof postgres>;
let db: ReturnType<typeof drizzle>;
let app: Hono;
let firmId: string;
let claimId: string;
let importId: string;
let letterId: string;
let decisionLetterId: string;
let adminUser: Awaited<ReturnType<typeof makeUser>>;
const userIds: string[] = [];

async function makeUser(role: string, tag: string) {
  const [user] = await db
    .insert(users)
    .values({
      email: `test-firm-rights-${tag}-${stamp}@example.com`,
      emailVerified: true,
      authProvider: 'magic_link',
      role,
    })
    .returning();
  userIds.push(user.id);
  const token = AuthService.generateTokens({
    userId: user.id,
    email: user.email,
    emailVerified: true,
    role,
    mfa: Math.floor(Date.now() / 1000),
  }).accessToken;
  return { user, token };
}

async function makeMember(
  tag: string,
  rights: LawFirmRight[],
  role: 'member' | 'firm_admin' = 'member'
) {
  const who = await makeUser('law_firm', tag);
  const [member] = await db
    .insert(lawFirmMembers)
    .values({
      lawFirmId: firmId,
      userId: who.user.id,
      role,
      rightFiling: rights.includes('filing'),
      rightLetters: rights.includes('letters'),
      rightStatements: rights.includes('statements'),
      rightPayouts: rights.includes('payouts'),
    })
    .returning();
  return { ...who, member };
}

const request = (method: string, url: string, token: string, body?: object) =>
  app.request(`http://localhost${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

const setRights = (memberId: string, rights: object, token = adminUser.token) =>
  request(
    'PATCH',
    `/api/admin/law-firms/${firmId}/members/${memberId}/rights`,
    token,
    rights
  );

/** Every portal endpoint as registered, with the right it belongs to. */
function endpoints(): { method: string; url: string; right: LawFirmRight }[] {
  const seen = new Map<
    string,
    { method: string; url: string; right: LawFirmRight }
  >();
  const add = (
    base: string,
    router: Hono,
    right: (p: string) => LawFirmRight
  ) => {
    for (const r of router.routes) {
      if (r.method === 'ALL' || (base === '' && r.path === '/me')) continue;
      const url = `/api/law-firm${base}${r.path === '/' ? '' : r.path}`
        .replace(':kind{ze|bescheid}', 'ze')
        .replace(/:\w+/g, claimId);
      seen.set(`${r.method} ${url}`, {
        method: r.method,
        url,
        right: right(r.path),
      });
    }
  };
  add('', lawFirm, (p) =>
    p.includes('correspondence') ? 'letters' : 'filing'
  );
  add('/letters', lawFirmLetters, () => 'letters');
  add('/payouts', lawFirmPayouts, (p) =>
    /^\/(statements|reconciliation)/.test(p) ? 'statements' : 'payouts'
  );
  return [...seen.values()];
}

async function makeLetter(letterType: 'refund_decision' | 'other') {
  const owner = userIds[0];
  const [doc] = await db
    .insert(documents)
    .values({
      userId: owner,
      fileName: `${letterType}.pdf`,
      fileType: 'application/pdf',
      fileSize: 10,
      s3Key: `test/${stamp}-${letterType}.pdf`,
      documentType: 'drv_letter',
      status: 'completed',
    })
    .returning();
  const [corr] = await db
    .insert(claimCorrespondence)
    .values({
      claimId,
      documentId: doc.id,
      direction: 'provider_in',
      source: 'portal_upload',
      lawFirmId: firmId,
      uploadedBy: owner,
    })
    .returning();
  await db.insert(letterRows).values({
    lawFirmId: firmId,
    uploadedBy: owner,
    documentId: doc.id,
    fileName: doc.fileName,
    fileType: doc.fileType,
    fileSize: 10,
    fileSha256: `${stamp}${letterType}`.padEnd(64, '0').slice(0, 64),
    s3Key: doc.s3Key,
    status: 'matched',
    ocrStatus: 'done',
    letterType,
    matchReason: 'az',
    claimId,
    correspondenceId: corr.id,
  });
  return corr.id;
}

beforeEach(trustFiles);
describe('law firm rights per person', () => {
  beforeAll(async () => {
    client = postgres(TEST_DATABASE_URL, { max: 5 });
    db = drizzle(client, { schema });
    app = new Hono();
    app.route('/api/law-firm/payouts', lawFirmPayouts);
    app.route('/api/law-firm/letters', lawFirmLetters);
    app.route('/api/law-firm', lawFirm);
    app.route('/api/admin', admin);

    const [firm] = await db
      .insert(lawFirms)
      .values({ name: `Rights ${stamp}`, active: true })
      .returning();
    firmId = firm.id;
    adminUser = await makeUser('admin', 'admin');
    const [claim] = await db
      .insert(claimsTable)
      .values({
        userId: adminUser.user.id,
        status: 'submitted',
        workflowState: 'submitted',
        caseType: 'drv_refund',
        firstName: 'Emily',
        lastName: 'Carter',
        iban: IBAN,
        accountHolderName: 'Holder Carter',
        payoutTarget: 'client',
        handlingRoute: 'law_firm',
        lawFirmId: firmId,
        lawFirmCaseState: 'new',
        lawFirmAssignedAt: new Date(),
        lawFirmReleasedAt: new Date(),
        submittedAt: new Date(),
      })
      .returning();
    claimId = claim.id;

    const [imp] = await db
      .insert(statementImports)
      .values({
        lawFirmId: firmId,
        uploadedBy: adminUser.user.id,
        fileName: 'konto.csv',
        fileKind: 'csv',
        columnMap: { valueDate: 'a', amount: 'b', reference: 'c' },
        lineCount: 2,
      })
      .returning();
    importId = imp.id;
    await db.insert(statementLines).values([
      {
        importId,
        lawFirmId: firmId,
        lineNo: 1,
        valueDate: '2026-12-01',
        amount: '100.00',
        reference: 'incoming',
        status: 'unmatched',
        dedupeHash: `${stamp}-1`,
      },
      {
        importId,
        lawFirmId: firmId,
        lineNo: 2,
        valueDate: '2026-12-02',
        amount: '-6768.32',
        reference: 'outgoing payout',
        status: 'debit',
        dedupeHash: `${stamp}-2`,
      },
      {
        importId,
        lawFirmId: firmId,
        lineNo: 3,
        reference: 'outgoing, amount unreadable',
        status: 'invalid',
        dedupeHash: `${stamp}-3`,
      },
    ]);
    letterId = await makeLetter('other');
    decisionLetterId = await makeLetter('refund_decision');
  });

  afterAll(async () => {
    try {
      const invited = await client`
        SELECT user_id FROM shared.law_firm_members WHERE law_firm_id = ${firmId}::uuid`;
      const ids = [...new Set([...userIds, ...invited.map((r) => r.user_id)])];
      await db
        .delete(statementLines)
        .where(eq(statementLines.lawFirmId, firmId));
      await db
        .delete(statementImports)
        .where(eq(statementImports.lawFirmId, firmId));
      await db
        .delete(statementLayouts)
        .where(eq(statementLayouts.lawFirmId, firmId));
      await db.delete(letterRows).where(eq(letterRows.lawFirmId, firmId));
      await db
        .delete(claimCorrespondence)
        .where(eq(claimCorrespondence.claimId, claimId));
      await db.delete(claimsTable).where(eq(claimsTable.id, claimId));
      await db
        .delete(lawFirmMembers)
        .where(eq(lawFirmMembers.lawFirmId, firmId));
      await db.delete(documents).where(inArray(documents.userId, ids));
      await db.delete(auditLogs).where(inArray(auditLogs.userId, ids));
      await db.delete(profiles).where(inArray(profiles.userId, ids));
      await db.delete(users).where(inArray(users.id, ids));
      await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
    } finally {
      await client.end();
    }
  });

  it('refuses every endpoint to a member without its right, firm admin or not', async () => {
    const all = endpoints();
    expect(all.length).toBeGreaterThanOrEqual(20);
    for (const missing of LAW_FIRM_RIGHTS) {
      const who = await makeMember(
        `no-${missing}`,
        LAW_FIRM_RIGHTS.filter((r) => r !== missing),
        'firm_admin'
      );
      for (const e of all) {
        const res = await request(e.method, e.url, who.token);
        const body = await res.text();
        const denied = body.includes('firm_right_missing');
        expect(denied, `${e.method} ${e.url} without ${missing}`).toBe(
          e.right === missing
        );
        if (denied) expect(res.status).toBe(403);
      }
      await db
        .delete(lawFirmMembers)
        .where(eq(lawFirmMembers.id, who.member.id));
    }
  });

  it('the payout export is named after the day in Berlin', async () => {
    const day = new Date().toISOString().slice(0, 10);
    vi.useFakeTimers({ now: new Date(`${day}T23:30:00Z`), toFake: ['Date'] });
    try {
      const who = await makeMember('export', ['payouts']);
      const res = await request(
        'GET',
        '/api/law-firm/payouts/export.csv',
        who.token
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Disposition')).toContain(
        `Uebersicht_Ueberweisungen_${addDaysIso(day, 1)}.csv`
      );
      await db
        .delete(lawFirmMembers)
        .where(eq(lawFirmMembers.id, who.member.id));
    } finally {
      vi.useRealTimers();
    }
  });

  it('a statement upload answers with a receipt and nothing else', async () => {
    const who = await makeMember('statements', ['statements']);
    const send = (...files: [name: string, text: string][]) => {
      const form = new FormData();
      for (const [name, text] of files)
        form.append('file', new File([text], name));
      return app.request('http://localhost/api/law-firm/payouts/statements', {
        method: 'POST',
        headers: { Authorization: `Bearer ${who.token}` },
        body: form,
      });
    };
    const text = `Valuta;Verwendungszweck;Betrag\n21.12.26;Zz Receipt ${firmId};4711,99\n21.12.26;Zz Out;-12,00`;
    await confirmLayout(firmId, 'Valuta;Verwendungszweck;Betrag');
    const res = await send(['Konto.csv', text]);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      success: true,
      receipt: {
        fileName: 'Konto.csv',
        receivedAt: expect.any(String),
        repeat: false,
        transactionCount: 2,
      },
    });
    const repeat = await (await send(['Neu.csv', text])).json();
    expect(repeat.receipt).toEqual({
      ...body.receipt,
      repeat: true,
    });
    const last = await (
      await request('GET', '/api/law-firm/payouts/statements/last', who.token)
    ).json();
    expect(last.last).toEqual({
      fileName: 'Konto.csv',
      createdAt: body.receipt.receivedAt,
      uploadedBy: who.user.email,
    });
    // A file ATLAES cannot read is received all the same.
    const broken = await send(['Kaputt.xlsx', 'PK no zip']);
    expect(broken.status).toBe(200);
    expect((await broken.json()).receipt.transactionCount).toBeNull();

    for (const [files, code] of [
      [[['a.pdf', 'x']], 'wrong_format'],
      [[], 'wrong_format'],
      [
        [
          ['a.csv', 'x'],
          ['b.csv', 'y'],
        ],
        'one_file',
      ],
    ] as [[string, string][], string][]) {
      const refused = await send(...files);
      expect(refused.status).toBe(400);
      expect((await refused.json()).code).toBe(code);
    }
    // Nothing of what is inside can be asked for.
    for (const path of [
      `/statements/${importId}`,
      '/statements/preview',
      '/reconciliation',
    ])
      for (const method of ['GET', 'POST'])
        expect(
          (
            await request(
              method,
              `/api/law-firm/payouts${path}`,
              who.token,
              method === 'POST' ? {} : undefined
            )
          ).status
        ).toBe(404);
  });

  /** Letters on the case itself exist for the other services only. */
  const otherService = async (run: () => Promise<void>) => {
    const set = (caseType: string) =>
      db
        .update(claimsTable)
        .set({ caseType })
        .where(eq(claimsTable.id, claimId));
    await set('bav_cashout');
    try {
      await run();
    } finally {
      await set('drv_refund');
    }
  };

  it('a DRV case shows no letter and no letter event, and takes no upload', async () => {
    const url = `/api/law-firm/claims/${claimId}`;
    const who = await makeMember('drv-letters', LAW_FIRM_RIGHTS.slice());
    await db.insert(claimWorkflowStates).values({
      claimId,
      state: 'submitted',
      triggeredBy: 'law_firm',
      metadata: {
        type: 'law_firm_event',
        event: 'drv_letter_received',
        correspondenceId: decisionLetterId,
        letterType: 'refund_decision',
        note: 'only for the test',
      },
    });
    const text = await (await request('GET', url, who.token)).text();
    expect(JSON.parse(text).correspondence).toEqual([]);
    expect(text).not.toMatch(/drv_letter_received|refund_decision/);
    expect(
      (
        await request(
          'GET',
          `${url}/correspondence/${letterId}/download`,
          who.token
        )
      ).status
    ).toBe(404);
    const form = new FormData();
    form.append(
      'file',
      new File(['%PDF-1.4'], 'brief.pdf', { type: 'application/pdf' })
    );
    const res = await app.request(`http://localhost${url}/correspondence`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${who.token}` },
      body: form,
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('Posteingang');
    // One person per firm holds the payout right.
    await db.delete(lawFirmMembers).where(eq(lawFirmMembers.id, who.member.id));
    await db
      .delete(claimWorkflowStates)
      .where(eq(claimWorkflowStates.claimId, claimId));
  });

  it('keeps bank data and the decision out of the case without the payout right', () =>
    otherService(async () => {
      const url = `/api/law-firm/claims/${claimId}`;
      const who = await makeMember('filing-letters', ['filing', 'letters']);
      const text = await (await request('GET', url, who.token)).text();
      const body = JSON.parse(text);
      expect(body.claim.claimant.ibanMasked).toBeNull();
      expect(body.claim.claimant.accountHolderName).toBeNull();
      expect(body.claim.payoutTarget).toBeNull();
      expect(text).not.toContain('Holder Carter');
      expect(body.correspondence.map((c: { id: string }) => c.id)).toEqual([
        letterId,
      ]);
      const download = (id: string) =>
        request('GET', `${url}/correspondence/${id}/download`, who.token);
      expect((await download(letterId)).status).toBe(200);
      expect((await download(decisionLetterId)).status).toBe(404);

      const filing = await makeMember('filing', ['filing']);
      const own = await (await request('GET', url, filing.token)).json();
      expect(own.correspondence).toEqual([]);
    }));

  it('shows letter events only to those who may see the letter', () =>
    otherService(async () => {
      const url = `/api/law-firm/claims/${claimId}`;
      const event = (metadata: object) => ({
        claimId,
        state: 'submitted',
        triggeredBy: 'law_firm',
        metadata: { type: 'law_firm_event', ...metadata },
      });
      await db.insert(claimWorkflowStates).values([
        event({ event: 'downloaded', note: 'plain event' }),
        event({
          event: 'correspondence_uploaded',
          correspondenceId: letterId,
          note: 'note on a letter',
        }),
        event({
          event: 'correspondence_uploaded',
          correspondenceId: decisionLetterId,
          note: 'Bescheid 6.768,32 EUR an Kunde',
        }),
        event({
          event: 'drv_letter_received',
          correspondenceId: decisionLetterId,
          letterType: 'refund_decision',
        }),
      ]);
      const seen = async (tag: string, rights: LawFirmRight[]) => {
        const who = await makeMember(tag, rights);
        const body = await (await request('GET', url, who.token)).json();
        await db
          .delete(lawFirmMembers)
          .where(eq(lawFirmMembers.id, who.member.id));
        return body.events
          .map((e: { event: string; note: string | null }) => e.note ?? e.event)
          .sort();
      };
      expect(await seen('ev-filing', ['filing'])).toEqual(['plain event']);
      expect(await seen('ev-letters', ['filing', 'letters'])).toEqual([
        'note on a letter',
        'plain event',
      ]);
      expect(
        await seen('ev-payouts', ['filing', 'letters', 'payouts'])
      ).toEqual([
        'Bescheid 6.768,32 EUR an Kunde',
        'drv_letter_received',
        'note on a letter',
        'plain event',
      ]);
      // ATLAES still sees everything.
      const ops = await request(
        'GET',
        `/api/admin/claims/${claimId}/correspondence`,
        adminUser.token
      );
      expect((await ops.json()).events).toHaveLength(4);
    }));

  it('closes the letters together with the case after the 24 hours', () =>
    otherService(async () => {
      const who = await makeMember('late', ['filing', 'letters']);
      const url = `/api/law-firm/claims/${claimId}/correspondence/${letterId}/download`;
      const set = (submitted: Date | null, saved: Date | null) =>
        db
          .update(claimsTable)
          .set({
            lawFirmSubmittedAt: submitted,
            lawFirmSubmissionSavedAt: saved,
          })
          .where(eq(claimsTable.id, claimId));
      try {
        await set(new Date(), new Date());
        expect((await request('GET', url, who.token)).status).toBe(200);
        await set(new Date(), new Date(Date.now() - 25 * 3600_000));
        expect((await request('GET', url, who.token)).status).toBe(404);
        const ops = await request(
          'GET',
          `/api/admin/claims/${claimId}/correspondence/${letterId}/download`,
          adminUser.token
        );
        expect(ops.status).toBe(200);
      } finally {
        await set(null, null);
      }
    }));

  it('the general document list has no law-firm files, but the person’s own uploads', async () => {
    const who = await makeMember('docs', ['filing']);
    const file = (fileName: string, documentType: string | null) => ({
      userId: who.user.id,
      fileName,
      fileType: 'application/pdf',
      fileSize: 1,
      s3Key: `test/${stamp}-${fileName}`,
      documentType,
      status: 'completed',
    });
    await db
      .insert(documents)
      .values([
        file('bescheid.pdf', 'drv_letter'),
        file('antwort.pdf', 'correspondence'),
        file('passport.pdf', 'passport'),
        file('untyped.pdf', null),
      ]);
    const names = (await listOwnDocuments(who.user.id)).map((d) => d.fileName);
    expect(names.sort()).toEqual(['passport.pdf', 'untyped.pdf']);
  });

  it('returns the rights, and a change counts on the next request of an open session', async () => {
    const who = await makeMember('katja', ['filing']);
    const me = async () =>
      (await (await request('GET', '/api/law-firm/me', who.token)).json())
        .membership.rights;
    const queue = async () =>
      (await request('GET', '/api/law-firm/payouts', who.token)).status;
    expect(await me()).toEqual({
      filing: true,
      letters: false,
      statements: false,
      payouts: false,
    });
    expect(await queue()).toBe(403);

    expect((await setRights(who.member.id, { payouts: true })).status).toBe(
      200
    );
    expect((await me()).payouts).toBe(true);
    expect(await queue()).toBe(200);

    // One person per firm.
    const second = await makeMember('second', ['filing']);
    const refused = await setRights(second.member.id, { payouts: true });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatch(/another person/);

    expect((await setRights(who.member.id, { payouts: false })).status).toBe(
      200
    );
    expect(await queue()).toBe(403);
    // The others stayed, and saving the same again logs nothing.
    expect((await me()).filing).toBe(true);
    await setRights(who.member.id, { payouts: false });

    // Two grants at the same moment: one wins.
    const race = await Promise.all([
      setRights(who.member.id, { payouts: true }),
      setRights(second.member.id, { payouts: true }),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);

    const logs = await client`
      SELECT user_id, details FROM shared.audit_logs
      WHERE action = 'law_firm_member_rights_changed'
        AND details->>'membershipId' = ${who.member.id}
      ORDER BY created_at`;
    expect(logs.length).toBeGreaterThanOrEqual(2);
    expect(logs[0].user_id).toBe(adminUser.user.id);
    expect(logs[0].details.before.payouts).toBe(false);
    expect(logs[0].details.after.payouts).toBe(true);
    expect(logs[1].details.after.payouts).toBe(false);

    await client`UPDATE shared.law_firm_members SET right_payouts = false WHERE law_firm_id = ${firmId}::uuid`;
  });

  it('only ATLAES admins set rights; unknown or empty changes are refused', async () => {
    const who = await makeMember('self', ['filing']);
    expect(
      (await setRights(who.member.id, { payouts: true }, who.token)).status
    ).toBe(403);
    expect((await setRights(who.member.id, {})).status).toBe(400);
    expect((await setRights(who.member.id, { everything: true })).status).toBe(
      400
    );
    expect((await setRights(claimId, { filing: false })).status).toBe(404);
  });

  it('an admin who is a member has the rights of that membership only', async () => {
    const dev = await makeUser('admin', 'dev');
    expect((await request('GET', '/api/law-firm/me', dev.token)).status).toBe(
      403
    );
    await db.insert(lawFirmMembers).values({
      lawFirmId: firmId,
      userId: dev.user.id,
    });
    expect(
      (await request('GET', '/api/law-firm/claims', dev.token)).status
    ).toBe(200);
    expect(
      (await request('GET', '/api/law-firm/payouts', dev.token)).status
    ).toBe(403);
  });

  it('invites with the chosen rights and never with payouts', async () => {
    const email = `test-firm-rights-invitee-${stamp}@example.com`;
    const invite = (rights?: object) =>
      request(
        'POST',
        `/api/admin/law-firms/${firmId}/members`,
        adminUser.token,
        {
          email,
          firstName: 'Ina',
          lastName: 'Vite',
          ...(rights ? { rights } : {}),
        }
      );
    expect((await invite({ payouts: true })).status).toBe(400);

    const chosen = { filing: false, letters: true, statements: false };
    const { member } = await (await invite(chosen)).json();
    expect(member.rights).toEqual({ ...chosen, payouts: false });

    // Resending the invitation keeps the stored rights.
    await setRights(member.id, { payouts: true });
    const resent = (await (await invite()).json()).member;
    expect(resent.rights).toEqual({ ...chosen, payouts: true });

    // Someone removed and invited again starts without payouts.
    await request(
      'DELETE',
      `/api/admin/law-firms/${firmId}/members/${member.id}`,
      adminUser.token
    );
    const back = (await (await invite()).json()).member;
    expect(back.rights).toEqual({
      filing: true,
      letters: true,
      statements: true,
      payouts: false,
    });
  });

  it('migration 0064 keeps all rights of existing members, also when run twice', async () => {
    const name = `rights_mig_${stamp}`;
    const file = readFileSync(
      path.join(
        process.cwd(),
        'src/drizzle/migrations/0064_law_firm_member_rights.sql'
      ),
      'utf8'
    ).replaceAll('"shared"', `"${name}"`);
    const run = async () => {
      for (const s of file.split('--> statement-breakpoint')) {
        await client.unsafe(s);
      }
    };
    await client.unsafe(
      `CREATE SCHEMA ${name}; CREATE TABLE ${name}.law_firm_members (id int); INSERT INTO ${name}.law_firm_members VALUES (1), (2)`
    );
    try {
      await run();
      await client.unsafe(
        `UPDATE ${name}.law_firm_members SET right_payouts = false WHERE id = 2; INSERT INTO ${name}.law_firm_members (id) VALUES (3)`
      );
      await run();
      const rows = await client.unsafe(
        `SELECT * FROM ${name}.law_firm_members ORDER BY id`
      );
      const all = {
        right_filing: true,
        right_letters: true,
        right_statements: true,
      };
      expect(rows.map((r) => ({ ...r }))).toEqual([
        { id: 1, ...all, right_payouts: true },
        { id: 2, ...all, right_payouts: false },
        { id: 3, ...all, right_payouts: false },
      ]);
    } finally {
      await client.unsafe(`DROP SCHEMA ${name} CASCADE`);
    }
  });
});

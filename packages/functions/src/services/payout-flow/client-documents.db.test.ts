/**
 * "Your refund documents" and the confirmation document (launch handover
 * ch. 08) against PostgreSQL. Files are kept in memory. Sample IBAN only.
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
import { Hono } from 'hono';

const store = vi.hoisted(() => ({
  files: new Map<string, Buffer>(),
  fail: false,
}));
vi.mock('../../utils/s3', async (original) => ({
  ...(await original<typeof import('../../utils/s3')>()),
  uploadFile: async (key: string, bytes: Buffer) => {
    if (store.fail) throw new Error('storage is down');
    store.files.set(key, bytes);
    return key;
  },
  deleteFile: async (key: string) => {
    store.files.delete(key);
  },
  downloadFile: async (key: string) => {
    const f = store.files.get(key);
    if (!f) throw new Error('no such file');
    return f;
  },
  getPresignedUrl: async (key: string) => `https://files.example.com/${key}`,
}));

import { db } from '../../utils/db';
import { AuthService } from '../../utils/auth';
import { unzip } from '../../test/unzip';
import { refundConfirmations } from '../../drizzle/schema/after-payout';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  payoutDecisions,
  payoutReleases,
  payoutSummaries,
} from '../../drizzle/schema/payout';
import {
  payoutEmailLog,
  payoutTasks,
} from '../../drizzle/schema/payout-emails';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { documents, users } from '../../drizzle/schema/shared';
import payoutRoutes from '../../routes/payout';
import payoutAdmin from '../../routes/payout-admin';
import { OpsSettingsService } from '../ops-settings';
import { PayoutEmailService } from '../payout-emails';
import { classifyFile } from '../closed-cases';
import { RefundConfirmationService } from './refund-confirmation';
import { REFUND_CONFIRMATION_VERSION } from './refund-confirmation-version';

const tag = Math.random().toString(36).slice(2, 8);
const NOW = new Date('2027-01-20T10:00:00Z');
const app = new Hono();
app.route('/api/account/payout', payoutRoutes);
app.route('/api/admin/payout', payoutAdmin);
const claimIds: string[] = [];
let n = 0;
let startsOn: string | null = '2027-01-01';
let approvedText: string | null;

const person = async (role: 'user' | 'admin' = 'user') => {
  const email = `rd-${++n}-${tag}@example.com`;
  const [u] = await db
    .insert(users)
    .values({ email, emailVerified: true, role })
    .returning();
  const token = AuthService.generateTokens({
    userId: u.id,
    email,
    emailVerified: true,
    role,
  }).accessToken;
  return { id: u.id, headers: { Authorization: `Bearer ${token}` } };
};
async function file(userId: string, fileName: string) {
  const s3Key = `test/${tag}/${++n}/${fileName}`;
  store.files.set(s3Key, Buffer.from(`content of ${fileName}`));
  const [d] = await db
    .insert(documents)
    .values({
      userId,
      fileName,
      fileType: 'application/pdf',
      fileSize: 10,
      s3Key,
      documentType: 'test',
      status: 'completed',
    })
    .returning();
  return d;
}
async function payout(
  over: Partial<typeof payoutReleases.$inferInsert> = {},
  owner?: Awaited<ReturnType<typeof person>>,
  claimId?: string
) {
  const u = owner ?? (await person());
  if (!claimId) {
    const [c] = await db
      .insert(claimsTable)
      .values({
        userId: u.id,
        status: 'completed',
        caseType: 'drv_refund',
        handlingRoute: 'law_firm',
        firstName: 'Robin',
        lastName: 'Example',
      })
      .returning();
    claimId = c.id;
    claimIds.push(c.id);
  }
  const [d] = await db
    .insert(payoutDecisions)
    .values({
      claimId,
      documentId: (await file(u.id, 'bescheid.PDF')).id,
      receivedAt: '2026-12-20',
      decisionDate: '2026-12-15',
      atlaesReceivedAt: '2026-12-20',
      clientReviewBy: '2027-01-10',
      office: 'Deutsche Rentenversicherung Bund',
      refundAmountEur: '10000.00',
      publishedAt: new Date('2026-12-21T09:00:00Z'),
    })
    .returning();
  const [r] = await db
    .insert(payoutReleases)
    .values({
      claimId,
      decisionId: d.id,
      amountReceivedEur: '10000.00',
      valueDate: '2027-01-04',
      feeEur: '1178.50',
      lawFirmFeeEur: '178.50',
      atlaesShareEur: '1000.00',
      clientAmountEur: '8821.50',
      status: 'signed',
      matchedAt: new Date('2027-01-04T09:00:00Z'),
      signedAt: new Date('2027-01-05T09:00:00Z'),
      zeS3Key: (await file(u.id, 'ze.pdf')).s3Key,
      route: 'A',
      account: {
        accountHolder: 'Robin Example',
        bank: 'Test Bank',
        country: 'DE',
        currency: 'EUR',
        iban: 'DE89370400440532013000',
      },
      receiptStatus: 'confirmed',
      receiptStatusAt: NOW,
      completedAt: NOW,
      completionReason: 'receipt_confirmed',
      ...over,
    })
    .returning();
  await db.insert(payoutLines).values({
    claimId,
    payoutReleaseId: r.id,
    kind: 'client',
    route: 'A',
    recipient: 'Robin Example',
    amount: '8821.50',
    account: 'DE89370400440532013000',
    transferMethod: 'SEPA',
    reference: 'Beitragserstattung',
    status: 'paid',
    paidOn: '2027-01-06',
  });
  await db.insert(payoutSummaries).values({
    releaseId: r.id,
    version: 1,
    kind: 'payment',
    status: 'ready',
    dispatchedOn: '2027-01-06',
    documentId: (await file(u.id, 'summary.pdf')).id,
    fileName: 'Payment-Summary-2027-01-06.pdf',
  });
  return { owner: u, claimId, releaseId: r.id };
}
const get = (p: Awaited<ReturnType<typeof payout>>, path = '') =>
  app.request(`/api/account/payout/release/${p.releaseId}/documents${path}`, {
    headers: p.owner.headers,
  });
const kinds = async (p: Awaited<ReturnType<typeof payout>>) =>
  ((await (await get(p)).json()) as any).documents.map((d: any) => d.kind);
const sync = (claimId: string, now = NOW) =>
  RefundConfirmationService.sync(claimId, now);
const versions = (releaseId: string) =>
  RefundConfirmationService.history(releaseId);
const tasks = (releaseId: string) =>
  db
    .select()
    .from(payoutTasks)
    .where(
      and(
        eq(payoutTasks.releaseId, releaseId),
        eq(payoutTasks.kind, 'confirmation_failed')
      )
    );

beforeAll(() => {
  vi.spyOn(OpsSettingsService, 'refundConfirmation').mockImplementation(
    async () => ({
      startsOn,
      approval: approvedText
        ? {
            textVersion: approvedText,
            approvedOn: '2026-12-30',
            note: 'By e-mail, sample',
          }
        : null,
    })
  );
});
beforeEach(() => {
  startsOn = '2027-01-01';
  approvedText = REFUND_CONFIRMATION_VERSION;
  store.fail = false;
});
afterAll(async () => {
  vi.restoreAllMocks();
  await db.delete(payoutLines).where(inArray(payoutLines.claimId, claimIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
});

describe('refund documents of a payout', () => {
  it('lists, opens and packs exactly the client’s documents', async () => {
    const p = await payout();
    await sync(p.claimId);
    expect(await kinds(p)).toEqual([
      'decision',
      'instruction',
      'summary',
      'confirmation',
    ]);
    const one = (await (await get(p, '/decision')).json()) as any;
    expect(one.url).toMatch(/bescheid\.PDF$/);
    expect((await get(p, '/package')).status).toBe(404);
    const z = await get(p, '.zip');
    expect(z.status).toBe(200);
    expect(z.headers.get('content-type')).toBe('application/zip');
    const files = unzip(Buffer.from(await z.arrayBuffer()));
    expect(Object.keys(files)).toEqual([
      'Refund-decision-2026-12-15.pdf',
      'Signed-payment-instruction-2027-01-05.pdf',
      'Payment-Summary-2027-01-06.pdf',
      'Vividius-Confirmation-2027-01-20.pdf',
    ]);
    expect(files['Refund-decision-2026-12-15.pdf'].toString()).toBe(
      'content of bescheid.PDF'
    );
  });

  it('keeps two payouts of a claim apart, and strangers out', async () => {
    const first = await payout();
    const second = await payout(
      { previousReleaseId: first.releaseId },
      first.owner,
      first.claimId
    );
    const keys = async (p: typeof first) =>
      Promise.all(
        ['decision', 'instruction', 'summary'].map(
          async (k) => ((await (await get(p, `/${k}`)).json()) as any).url
        )
      );
    const [a, b] = [await keys(first), await keys(second)];
    expect(new Set([...a, ...b]).size).toBe(6);
    const stranger = { ...first, owner: await person() };
    for (const path of ['', '/decision', '.zip'])
      expect((await get(stranger, path)).status).toBe(404);
  });

  it('a ZIP that would miss a file is not handed out', async () => {
    const p = await payout();
    const [r] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, p.releaseId));
    store.files.delete(r.zeS3Key!);
    expect((await get(p, '.zip')).status).toBe(500);
    expect((await get(p, '/decision')).status).toBe(200);
  });
});

describe('the confirmation document', () => {
  it('off, before the start date or not completed: none', async () => {
    startsOn = null;
    const p = await payout();
    await sync(p.claimId);
    startsOn = '2027-01-21';
    await sync(p.claimId);
    expect(await versions(p.releaseId)).toHaveLength(0);
    startsOn = '2027-01-01';
    const open = await payout({
      completedAt: null,
      completionReason: null,
      receiptStatus: null,
      receiptStatusAt: null,
    });
    await sync(open.claimId);
    expect(await versions(open.releaseId)).toHaveLength(0);
    expect(await kinds(open)).toEqual(['decision', 'instruction', 'summary']);
  });

  it('one per payout, for both ways to complete, without an e-mail', async () => {
    for (const completionReason of [
      'receipt_confirmed',
      'no_issue_reported',
    ] as const) {
      const p = await payout({ completionReason });
      await Promise.all([sync(p.claimId), sync(p.claimId), sync(p.claimId)]);
      await sync(p.claimId);
      const [v, ...more] = await versions(p.releaseId);
      expect(more).toHaveLength(0);
      expect(v).toMatchObject({ status: 'ready', version: 1 });
      const mails = await db
        .select()
        .from(payoutEmailLog)
        .where(eq(payoutEmailLog.claimId, p.claimId));
      expect(mails).toHaveLength(0);
    }
  });

  it('is written by the usual run after an action', async () => {
    const p = await payout();
    await PayoutEmailService.run(p.claimId, NOW);
    expect((await versions(p.releaseId))[0]?.status).toBe('ready');
  });

  it('corrected figures: a new version, the old one withdrawn', async () => {
    const p = await payout();
    await sync(p.claimId);
    await db
      .update(payoutLines)
      .set({ paidOn: '2027-01-07' })
      .where(eq(payoutLines.payoutReleaseId, p.releaseId));
    // Also when it was switched off in between: nothing wrong stays.
    startsOn = null;
    await sync(p.claimId);
    expect(await kinds(p)).not.toContain('confirmation');
    startsOn = '2027-01-01';
    await sync(p.claimId);
    const all = await versions(p.releaseId);
    expect(all.map((v) => [v.version, v.status])).toEqual([
      [2, 'ready'],
      [1, 'withdrawn'],
    ]);
    expect(JSON.stringify(all[0].facts)).toContain('7 January 2027');
    // The withdrawn file stays on file.
    expect(all[1].documentId).toBeTruthy();
  });

  it('a payout that is no longer completed loses it', async () => {
    const p = await payout();
    await sync(p.claimId);
    await db
      .update(payoutReleases)
      .set({ completedAt: null, completionReason: null })
      .where(eq(payoutReleases.id, p.releaseId));
    await sync(p.claimId);
    expect(await kinds(p)).toEqual(['decision', 'instruction', 'summary']);
  });

  it('missing figure: a task, no zero, the other files stay', async () => {
    const p = await payout({ clientAmountEur: '8000.00' });
    await sync(p.claimId);
    await sync(p.claimId);
    expect((await versions(p.releaseId))[0]).toMatchObject({
      status: 'failed',
      documentId: null,
    });
    expect(await tasks(p.releaseId)).toMatchObject([
      { status: 'open', detail: expect.stringMatching(/do not add up/) },
    ]);
    expect(await kinds(p)).toEqual(['decision', 'instruction', 'summary']);
    expect((await get(p, '.zip')).status).toBe(200);
    await db
      .update(payoutReleases)
      .set({ clientAmountEur: '8821.50' })
      .where(eq(payoutReleases.id, p.releaseId));
    await sync(p.claimId);
    expect(await kinds(p)).toContain('confirmation');
    expect((await tasks(p.releaseId))[0].status).toBe('done');
  });

  it('staff: try again after a failure, replace only with a reason', async () => {
    const p = await payout();
    store.fail = true;
    await sync(p.claimId);
    const staff = await person('admin');
    const post = (who: { headers: Record<string, string> }, body = {}) =>
      app.request(
        `/api/admin/payout/claims/${p.claimId}/releases/${p.releaseId}/refund-confirmation`,
        {
          method: 'POST',
          headers: { ...who.headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      );
    expect((await post(staff)).status).toBe(409);
    store.fail = false;
    expect((await post(p.owner)).status).toBe(403);
    expect((await post(staff)).status).toBe(200);
    expect((await post(staff)).status).toBe(400);
    expect((await post(staff, { reason: 'Name misspelt' })).status).toBe(200);
    expect((await versions(p.releaseId)).map((v) => v.status)).toEqual([
      'ready',
      'withdrawn',
    ]);
    const [v] = await db
      .select({ key: documents.s3Key })
      .from(refundConfirmations)
      .innerJoin(documents, eq(documents.id, refundConfirmations.documentId))
      .where(eq(refundConfirmations.releaseId, p.releaseId))
      .limit(1);
    expect(await classifyFile(v.key)).toEqual({
      claimIds: [p.claimId],
      open: true,
    });
  });

  it('without the firm’s approval of this text: none, whatever the date', async () => {
    const p = await payout();
    for (const text of [null, 'confirmation-v0']) {
      approvedText = text;
      await sync(p.claimId);
      expect(await versions(p.releaseId)).toHaveLength(0);
    }
    approvedText = REFUND_CONFIRMATION_VERSION;
    await sync(p.claimId);
    expect(await versions(p.releaseId)).toMatchObject([{ status: 'ready' }]);
  });

  it('“Replace” takes nothing away when no new one can be written', async () => {
    const p = await payout();
    await sync(p.claimId);
    const staff = await person('admin');
    const replace = () =>
      RefundConfirmationService.retry(
        p.claimId,
        p.releaseId,
        'Name misspelt',
        staff
      );
    const kept = async () => {
      expect(await versions(p.releaseId)).toMatchObject([
        { version: 1, status: 'ready' },
      ]);
      expect(await kinds(p)).toContain('confirmation');
    };
    startsOn = null;
    await expect(replace()).rejects.toMatchObject({ status: 409 });
    await kept();
    startsOn = '2027-01-21';
    await expect(replace()).rejects.toMatchObject({ status: 409 });
    startsOn = '2027-01-01';
    approvedText = null;
    await expect(replace()).rejects.toMatchObject({ status: 409 });
    await kept();
    // Another wording without an approval does not remove it either.
    const [v] = await versions(p.releaseId);
    const facts = v.facts as { paragraphs: string[] };
    await db
      .update(refundConfirmations)
      .set({ facts: { ...facts, paragraphs: ['Earlier wording'] } as never })
      .where(eq(refundConfirmations.id, v.id));
    await sync(p.claimId);
    await kept();
  });

  it('“Replace”: the client keeps the document until the new one is saved', async () => {
    const p = await payout();
    await sync(p.claimId);
    const staff = await person('admin');
    const replace = () =>
      RefundConfirmationService.retry(
        p.claimId,
        p.releaseId,
        'Name misspelt',
        staff
      );
    const [first] = await versions(p.releaseId);
    store.fail = true;
    await expect(replace()).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('keeps the current one'),
    });
    expect(await versions(p.releaseId)).toEqual([first]);
    expect(await kinds(p)).toContain('confirmation');
    expect(await tasks(p.releaseId)).toHaveLength(0);

    store.fail = false;
    const files = store.files.size;
    // A second click at the same moment makes no second version or file.
    const both = await Promise.allSettled([replace(), replace()]);
    expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(await versions(p.releaseId)).toMatchObject([
      { version: 2, status: 'ready' },
      { version: 1, status: 'withdrawn', withdrawnReason: 'Name misspelt' },
    ]);
    expect(store.files.size).toBe(files + 1);
  });
});

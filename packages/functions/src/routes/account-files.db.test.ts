/**
 * Files staff put into the client's account (migration 0133) against
 * PostgreSQL, with the storage in memory: the admin routes, the client's
 * list and links, and what must not change.
 */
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
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { createHash, randomUUID } from 'crypto';
import { Hono } from 'hono';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import * as s3 from '../utils/s3';
import {
  currentFileAudience,
  fileLinkUrl,
  withFileAudience,
} from '../utils/file-link';
import { AuthService } from '../utils/auth';
import type { StaffRole } from '../utils/staff-roles';
import { accountFiles } from '../drizzle/schema/account-files';
import {
  claimDocuments,
  claimsTable,
  claimWorkflowStates,
} from '../drizzle/schema/claims';
import {
  claimDocumentVersions,
  clientRequests,
} from '../drizzle/schema/client-requests';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { payoutReleases } from '../drizzle/schema/payout';
import { auditLogs, documents, users } from '../drizzle/schema/shared';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { submissionPackVersions } from '../drizzle/schema/submission-packs';
import { checksOf } from '../services/claim-checks';
import { ClaimsApplicationService } from '../services/claims-application';
import { openRequest } from '../services/client-requests';
import { ClientUpdatesService } from '../services/client-updates';
import { claimCase } from '../services/client-updates/case-columns';
import { claimEndings } from '../services/client-updates/ended-by';
import account from './account';
import accountFilesAdmin from './account-files-admin';
import admin from './admin';
import documentsRouter from './documents';
import files from './files';

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/account', account);
app.route('/api/documents', documentsRouter);
app.route('/api/admin', admin);
app.route('/api/admin/account-files', accountFilesAdmin);
app.route('/api/files', files);

const ids: Record<string, string> = {};
const tokens: Record<string, string> = {};
const claimIds: string[] = [];
const letterIds: string[] = [];
const stored = new Map<string, Buffer>();

const email = (who: string) => `account-file-${who}-${tag}@example.com`;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
let n = 0;
/** Another content every time, always the same size. */
const pdf = () =>
  Buffer.from(`%PDF-1.7 ${tag} ${String(++n).padStart(6, '0')}`);

async function makeUser(who: string, role: string, staffRole?: StaffRole) {
  const [u] = await db
    .insert(users)
    .values({ email: email(who), emailVerified: true, role })
    .returning();
  if (staffRole)
    await db.insert(staffRoles).values({ userId: u.id, role: staffRole });
  ids[who] = u.id;
  tokens[who] = AuthService.generateTokens({
    userId: u.id,
    email: u.email,
    emailVerified: true,
    role,
  }).accessToken;
}

async function newCase(over: Partial<typeof claimsTable.$inferInsert> = {}) {
  const who = `client${++n}`;
  if (!over.userId) await makeUser(who, 'user');
  const [row] = await db
    .insert(claimsTable)
    .values({
      userId: ids[who],
      caseType: 'drv_refund',
      status: 'submitted',
      workflowState: 'submitted',
      firstName: 'Mei',
      lastName: 'Tanaka',
      submittedAt: new Date(),
      ...over,
    })
    .returning();
  claimIds.push(row.id);
  return { who, id: row.id as string };
}
type Case = Awaited<ReturnType<typeof newCase>>;

const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
const get = (who: string, path: string) =>
  app.request(path, { headers: as(who) });
const json = async (res: Response | Promise<Response>) =>
  (await (await res).json()) as any;

function publish(
  c: Case,
  bytes: Buffer,
  over: Record<string, string> = {},
  who = 'manager'
) {
  const form = new FormData();
  form.append('file', new File([new Uint8Array(bytes)], 'copy.pdf'));
  const fields: Record<string, string> = {
    title: 'Copy of your letter',
    requestKey: randomUUID(),
    confirmedEmail: email(c.who),
    confirmedSha256: sha(bytes),
    confirmedOrdinary: 'true',
    ...over,
  };
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return app.request(`/api/admin/account-files/claims/${c.id}`, {
    method: 'POST',
    headers: as(who),
    body: form,
  });
}
const withdraw = (
  c: Case,
  documentId: string,
  reason = 'Wrong file',
  who = 'manager'
) =>
  app.request(
    `/api/admin/account-files/claims/${c.id}/${documentId}/withdraw`,
    {
      method: 'POST',
      headers: { ...as(who), 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    }
  );
const state = async (c: Case, who = 'manager') =>
  json(get(who, `/api/admin/account-files/claims/${c.id}`));
const shared = async (c: Case) =>
  (await json(get(c.who, '/api/account/documents'))).documents.filter(
    (d: any) => d.role === 'account_file'
  );
const open = (url: string, method = 'GET') =>
  app.request(new URL(url).pathname, { method });
const published = (c: Case) =>
  db.select().from(accountFiles).where(eq(accountFiles.claimId, c.id));

/** A file on the claim that did not come this way. */
async function addDoc(
  c: Case,
  role: string | null,
  bytes: Buffer,
  key = `claims/${c.id}/${randomUUID()}.pdf`,
  documentType = role
) {
  stored.set(key, bytes);
  const [doc] = await db
    .insert(documents)
    .values({
      userId: ids[c.who],
      fileName: 'x.pdf',
      fileType: 'application/pdf',
      fileSize: bytes.length,
      s3Key: key,
      documentType,
    })
    .returning();
  if (role)
    await db
      .insert(claimDocuments)
      .values({ claimId: c.id, documentId: doc.id, documentRole: role });
  return doc.id as string;
}

/** A letter in the storage of the letter queue; null: filed on no claim. */
async function addLetter(claimId: string | null, over: object) {
  const bytes = pdf();
  const [row] = await db
    .insert(lawFirmLetters)
    .values({
      claimId,
      channel: 'staff_email',
      fileName: 'l.pdf',
      fileType: 'application/pdf',
      fileSize: bytes.length,
      fileSha256: sha(bytes),
      s3Key: `letters/${randomUUID()}.pdf`,
      status: 'resolved',
      ocrStatus: 'done',
      matchReason: 'manual',
      ...over,
    } as any)
    .returning();
  letterIds.push(row.id);
  return bytes;
}

beforeAll(async () => {
  await makeUser('manager', 'admin', 'manager');
  await makeUser('case', 'admin', 'case_manager');
  await makeUser('caller', 'admin', 'caller');
  await makeUser('firm', 'law_firm');
});

beforeEach(() => {
  vi.spyOn(s3, 'uploadFile').mockImplementation(async (key, body) => {
    stored.set(key, body);
  });
  vi.spyOn(s3, 'deleteFile').mockImplementation(async (key) => {
    stored.delete(key);
  });
  vi.spyOn(s3, 'downloadFile').mockImplementation(async (key) => {
    const b = stored.get(key);
    if (!b) throw new Error('gone');
    return b;
  });
  vi.spyOn(s3, 'openFile').mockImplementation(async (key, opts) => {
    const b = stored.get(key);
    return b
      ? {
          stream: opts?.headersOnly
            ? null
            : (new Blob([new Uint8Array(b)]).stream() as ReadableStream),
          size: b.length,
          contentType: 'application/pdf',
        }
      : null;
  });
  vi.spyOn(s3, 'getPresignedUrl').mockImplementation(
    async (key, expiresIn = 3600) => {
      const audience = currentFileAudience();
      return audience
        ? fileLinkUrl(audience, key, expiresIn)
        : `https://s3.test/${key}`;
    }
  );
});
afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  const all = Object.values(ids);
  await db.delete(lawFirmLetters).where(inArray(lawFirmLetters.id, letterIds));
  await db.delete(staffTasks).where(inArray(staffTasks.claimId, claimIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(documents).where(inArray(documents.userId, all));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(users).where(inArray(users.id, all));
});

it('migration 0133 can run twice', async () => {
  const path = fileURLToPath(
    new URL('../drizzle/migrations/0133_account_files.sql', import.meta.url)
  );
  for (const s of (await readFile(path, 'utf8')).split(
    '--> statement-breakpoint'
  ))
    await db.execute(sql.raw(s));
});

describe('upload to the customer account', () => {
  it('shows the client the file under the name staff gave it', async () => {
    const c = await newCase();
    const bytes = pdf();
    const res = await publish(c, bytes, {}, 'case');
    expect(res.status).toBe(200);
    const { documentId, repeated } = await json(res);
    expect(repeated).toBe(false);

    const [entry] = await shared(c);
    expect(entry).toMatchObject({
      id: documentId,
      title: 'Copy of your letter',
      fileName: 'copy.pdf',
      fileType: 'application/pdf',
    });
    // Not a storage link: that one could not be taken back.
    expect(entry.url).toContain('/api/files/');
    const file = await open(entry.url);
    expect(file.status).toBe(200);
    expect(file.headers.get('cache-control')).toContain('no-store');
    expect(Buffer.from(await file.arrayBuffer()).equals(bytes)).toBe(true);
    await open(entry.url, 'HEAD');

    const { files: rows, destination } = await state(c);
    expect(destination).toEqual({
      name: 'Mei Tanaka',
      email: email(c.who),
      claimRef: c.id.slice(0, 8),
    });
    expect(rows).toEqual([
      expect.objectContaining({
        documentId,
        publishedBy: email('case'),
        publishedTo: email(c.who),
        opened: 1,
        withdrawn: null,
      }),
    ]);
  });

  it('is not something the client did: nothing else changes', async () => {
    const c = await newCase({
      lastCustomerActivityAt: new Date('2026-12-01T10:00:00Z'),
      updatedAt: new Date('2026-12-02T10:00:00Z'),
    });
    await db.transaction((tx: any) =>
      openRequest(
        tx,
        {
          claimId: c.id,
          kind: 'evidence',
          text: 'Please send the page again',
          accepts: 'files',
        } as any,
        { actorId: ids.manager }
      )
    );
    const look = async () => {
      const [claim] = await db
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, c.id));
      return {
        claim,
        requests: await db
          .select()
          .from(clientRequests)
          .where(eq(clientRequests.claimId, c.id)),
        tasks: await db
          .select()
          .from(staffTasks)
          .where(eq(staffTasks.claimId, c.id)),
        checked: (await checksOf(claim)).documentVersion,
        todo: (await ClientUpdatesService.getAccountCase(ids[c.who]))!
          .anythingToDo,
        activity: (await ClientUpdatesService.getAccountCase(ids[c.who]))!
          .activity,
      };
    };
    const before = await look();
    expect(before.requests).toHaveLength(1);
    const { documentId } = await json(publish(c, pdf()));
    expect(await look()).toEqual(before);
    await withdraw(c, documentId);
    expect(await look()).toEqual(before);
  });

  it('publishes nothing twice when a request is repeated', async () => {
    const c = await newCase();
    const bytes = pdf();
    const requestKey = randomUUID();
    const size = stored.size;
    const answers = await Promise.all(
      [1, 2, 3].map(async () => json(publish(c, bytes, { requestKey })))
    );
    const again = await json(publish(c, bytes, { requestKey }));
    const all = [...answers, again];
    expect(new Set(all.map((a) => a.documentId)).size).toBe(1);
    expect(all.filter((a) => !a.repeated)).toHaveLength(1);
    expect(await published(c)).toHaveLength(1);
    expect(await shared(c)).toHaveLength(1);
    // The copies of the repeated requests are not left in the storage.
    expect(stored.size).toBe(size + 1);
    // The answer was lost and the form changed: not done, and said so.
    const other = await json(
      publish(c, pdf(), { title: 'Other', requestKey: randomUUID() })
    );
    for (const change of [
      { title: 'Another name' },
      { replaces: other.documentId, replaceReason: 'Better scan' },
    ]) {
      const res = await publish(c, bytes, { requestKey, ...change });
      expect(res.status).toBe(409);
      expect(await json(res)).toMatchObject({
        code: 'request_changed',
        error: expect.stringContaining('“Copy of your letter”'),
      });
    }
    expect((await shared(c)).map((d: any) => d.title).sort()).toEqual([
      'Copy of your letter',
      'Other',
    ]);
    const swap = {
      title: 'Better',
      requestKey: randomUUID(),
      replaces: other.documentId,
      replaceReason: 'Better scan',
    };
    const better = pdf();
    const done = await json(publish(c, better, swap));
    expect(await json(publish(c, better, swap))).toMatchObject({
      documentId: done.documentId,
      repeated: true,
    });
    for (const change of [{ replaceReason: 'Else' }, { replaces: '' }])
      expect(
        await json(publish(c, better, { ...swap, ...change }))
      ).toMatchObject({ code: 'request_changed' });
    await withdraw(c, done.documentId);

    // The same file from a new form, and a new file with the old key.
    expect(await json(publish(c, bytes))).toMatchObject({
      code: 'already_published',
    });
    expect(await json(publish(c, pdf(), { requestKey }))).toMatchObject({
      code: 'request_used',
    });
    expect(await shared(c)).toHaveLength(1);

    // A late repeat does not bring a withdrawn file back.
    await withdraw(c, again.documentId);
    expect(await json(publish(c, bytes, { requestKey }))).toMatchObject({
      repeated: true,
    });
    expect(await shared(c)).toHaveLength(0);
  });

  it('refuses what was not confirmed or cannot be shown', async () => {
    const c = await newCase();
    const bytes = pdf();
    const cases: [Record<string, string>, number, string | undefined][] = [
      [{ confirmedSha256: sha(pdf()) }, 409, 'preview_mismatch'],
      [{ confirmedSha256: '' }, 400, undefined],
      [{ confirmedEmail: email('other') }, 409, 'destination_changed'],
      [{ confirmedEmail: '' }, 400, undefined],
      [{ confirmedOrdinary: 'false' }, 400, 'invalid'],
      [{ title: ' ' }, 400, undefined],
      [{ requestKey: 'x' }, 400, undefined],
      [{ replaces: randomUUID() }, 400, undefined],
      [{ replaces: randomUUID(), replaceReason: 'x' }, 409, 'not_current'],
    ];
    for (const [over, status, code] of cases) {
      const res = await publish(c, bytes, over);
      expect([over, res.status, (await json(res)).code]).toEqual([
        over,
        status,
        code,
      ]);
    }
    expect((await publish(c, Buffer.from('<html></html>'))).status).toBe(400);
    expect((await publish(c, Buffer.alloc(0))).status).toBe(400);
    expect(await published(c)).toHaveLength(0);
    expect([...stored.keys()].some((k) => k.includes(c.id))).toBe(false);
  });

  it('only on the GPR claim the account shows', async () => {
    const draft = await newCase({ status: 'draft' });
    expect(await json(publish(draft, pdf()))).toMatchObject({
      code: 'not_shown',
    });
    const bav = await newCase({ caseType: 'bav_cashout' });
    expect(await json(publish(bav, pdf()))).toMatchObject({ code: 'not_gpr' });
    expect(await state(bav)).toMatchObject({ applicable: false, files: [] });

    const old = await newCase({ status: 'rejected' });
    const now = await newCase({ userId: ids[old.who] });
    const second = { ...now, who: old.who };
    expect((await state(old)).blocked).toBeTruthy();
    expect(await json(publish(old, pdf()))).toMatchObject({
      code: 'not_shown',
    });
    expect((await publish(second, pdf())).status).toBe(200);
    expect(await shared(second)).toHaveLength(1);
  });

  it('refuses decisions, payment files, packs and unread letters by content', async () => {
    const c = await newCase();
    const decision = pdf();
    await addDoc(c, 'drv_refund_decision', decision);
    const proof = pdf();
    await addDoc(
      c,
      null,
      proof,
      `claims/${c.id}/payout/confirmations/${randomUUID()}.pdf`,
      'payment_confirmation'
    );
    const pack = pdf();
    stored.set(`packs/${c.id}.pdf`, pack);
    await db.insert(submissionPackVersions).values({
      claimId: c.id,
      version: 1,
      s3Key: `packs/${c.id}.pdf`,
      generatedAt: new Date(),
    });
    const letter = (over: object) => addLetter(c.id, over);
    for (const [bytes, text] of [
      [decision, /decision/],
      [proof, /payout file/],
      [pack, /internal pack/],
      [await letter({ letterType: 'rejection' }), /decision/],
      [await letter({ status: 'needs_review' }), /letter queue/],
    ] as const) {
      const body = await json(publish(c, bytes));
      expect(body.code).toBe('own_flow');
      expect(body.error).toMatch(text);
    }
    expect(await published(c)).toHaveLength(0);
    // An ordinary letter that was handled may be shared.
    const ordinary = await letter({ letterType: 'other' });
    expect((await publish(c, ordinary)).status).toBe(200);

    // A file that cannot be compared is not let through.
    vi.spyOn(s3, 'downloadFile').mockRejectedValue(new Error('storage down'));
    const res = await publish(c, pdf());
    expect(res.status).toBe(503);
    expect(await shared(c)).toHaveLength(1);
  });
});

it('refuses letters and decisions of other cases and of none', async () => {
  const c = await newCase();
  const other = await newCase();
  const decision = pdf();
  await addDoc(other, 'drv_refund_decision', decision);
  const replaced = pdf();
  const old = await addDoc(other, null, replaced);
  await db.insert(claimDocumentVersions).values({
    claimId: other.id,
    documentId: old,
    documentRole: 'drv_refund_decision',
    reason: 'Wrong case',
  });
  for (const [bytes, text] of [
    // Still in the queue, without a case.
    [
      await addLetter(null, {
        letterType: 'refund_decision',
        status: 'needs_review',
      }),
      /letter queue/,
    ],
    [await addLetter(null, { status: 'dismissed' }), /not filed on this claim/],
    [
      await addLetter(other.id, { letterType: 'refund_decision' }),
      /not filed on this claim/,
    ],
    [
      await addLetter(null, { knownClaimId: other.id, letterType: 'other' }),
      /not filed on this claim/,
    ],
    [decision, /not filed on this claim/],
    [replaced, /not filed on this claim/],
  ] as const) {
    const res = await publish(c, bytes);
    expect(res.status).toBe(409);
    const body = await json(res);
    expect(body).toMatchObject({
      code: 'own_flow',
      error: expect.stringMatching(text),
    });
    // Whose it is stays with the letter queue.
    expect(body.error).not.toContain(other.id.slice(0, 8));
  }
  expect(await published(c)).toHaveLength(0);
  // On its own case it is that case's decision.
  expect((await json(publish(other, decision))).error).toMatch(
    /decision of the pension office/
  );
});

it('goes to the case it was uploaded on, for an account with two cases', async () => {
  const c = await newCase();
  const payout: Case = {
    who: c.who,
    id: (
      await newCase({
        userId: ids[c.who],
        payoutOnly: true,
        status: 'processing',
      })
    ).id,
  };
  // Nobody was invited to it: the client does not see that case.
  expect((await publish(payout, pdf())).status).toBe(409);
  await db.insert(payoutReleases).values({
    claimId: payout.id,
    status: 'open',
    amountReceivedEur: '5000.00',
    valueDate: '2026-12-01',
    feeEur: '500.00',
    lawFirmFeeEur: '100.00',
    atlaesShareEur: '400.00',
    clientAmountEur: '4500.00',
    matchedAt: new Date(),
    invitedAt: new Date(),
  } as typeof payoutReleases.$inferInsert);
  // The account opens on the payout now, and still shows both.
  for (const [at, title] of [
    [c, 'For the application'],
    [payout, 'For the payout'],
  ] as const) {
    const res = await publish(at, pdf(), { title });
    expect(res.status, title).toBe(200);
    const { documents: list } = await json(
      get(c.who, `/api/account/documents?claim=${at.id}`)
    );
    expect(
      list
        .filter((d: any) => d.role === 'account_file')
        .map((d: any) => d.title)
    ).toEqual([title]);
  }
});

it('does not change who closed a claim, as the client is told', async () => {
  const cases = [
    ['stopped', { triggeredBy: 'user', metadata: { action: 'confirm_stop' } }],
    ['ended', null],
  ] as const;
  for (const [ending, closing] of cases) {
    const c = await newCase({ status: 'rejected', workflowState: 'rejected' });
    if (closing)
      await db.insert(claimWorkflowStates).values({
        claimId: c.id,
        state: 'rejected',
        previousState: 'submitted',
        ...closing,
      });
    const told = async () => {
      const [row] = await db
        .select(claimCase)
        .from(claimsTable)
        .where(eq(claimsTable.id, c.id));
      return (await claimEndings([row as any])).get(c.id);
    };
    expect(await told()).toBe(ending);
    const { documentId } = await json(publish(c, pdf()));
    expect(await told()).toBe(ending);
    expect((await withdraw(c, documentId)).status).toBe(200);
    expect(await told()).toBe(ending);
  }
});

describe('remove from the customer account', () => {
  it('stops the file and its open links at once and keeps the original', async () => {
    const c = await newCase();
    const bytes = pdf();
    const { documentId } = await json(publish(c, bytes));
    const [{ url }] = await shared(c);
    expect((await open(url)).status).toBe(200);

    expect((await withdraw(c, documentId, ' ')).status).toBe(400);
    expect(await json(withdraw(c, documentId, 'Wrong person'))).toMatchObject({
      repeated: false,
    });
    expect(await shared(c)).toHaveLength(0);
    const late = await open(url);
    expect(late.status).toBe(403);
    expect(await late.text()).toBe('This file is no longer available.');
    const own = await json(get(c.who, '/api/documents'));
    expect(own.documents).toEqual([]);

    // A repeat keeps the first record.
    expect(
      await json(withdraw(c, documentId, 'Something else', 'case'))
    ).toMatchObject({ repeated: true });
    const [file] = (await state(c)).files;
    expect(file).toMatchObject({
      opened: 1,
      withdrawn: {
        by: email('manager'),
        reason: 'Wrong person',
        replacedBy: null,
      },
    });
    const versions = await db
      .select()
      .from(claimDocumentVersions)
      .where(eq(claimDocumentVersions.documentId, documentId));
    expect(versions).toHaveLength(1);

    const link = await json(
      get('case', `/api/admin/claims/${c.id}/documents/${documentId}/download`)
    );
    const original = await open(link.downloadUrl);
    expect(original.status).toBe(200);
    expect(Buffer.from(await original.arrayBuffer()).equals(bytes)).toBe(true);
    // Staff looking at it is not the client opening it.
    expect((await state(c)).files[0].opened).toBe(1);

    const history = await db
      .select({ m: claimWorkflowStates.metadata })
      .from(claimWorkflowStates)
      .where(eq(claimWorkflowStates.claimId, c.id));
    expect(history.map((h: any) => h.m.action).sort()).toEqual([
      'account_file_published',
      'account_file_withdrawn',
    ]);
    expect(
      await ClaimsApplicationService.getWorkflowHistory(c.id, ids[c.who])
    ).toEqual([]);
    const audit = await db
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, c.id),
          inArray(auditLogs.action, [
            'account_file_published',
            'account_file_withdrawn',
          ])
        )
      );
    expect(audit).toHaveLength(2);
  });

  it('replaces one file and leaves the others', async () => {
    const c = await newCase();
    const first = (await json(publish(c, pdf()))).documentId;
    const other = (await json(publish(c, pdf(), { title: 'Other' })))
      .documentId;
    const url = (await shared(c)).find((d: any) => d.id === first).url;
    const next = (
      await json(
        publish(c, pdf(), {
          title: 'Better scan',
          replaces: first,
          replaceReason: 'Page missing',
        })
      )
    ).documentId;
    expect((await shared(c)).map((d: any) => d.id).sort()).toEqual(
      [other, next].sort()
    );
    expect((await open(url)).status).toBe(403);
    const old = (await state(c)).files.find((f: any) => f.documentId === first);
    expect(old.withdrawn).toMatchObject({
      reason: 'Page missing',
      replacedBy: next,
    });
  });

  it('leaves what the client sent and what has its own flow', async () => {
    const c = await newCase();
    for (const role of ['passport', 'drv_refund_decision', 'bav_extra']) {
      const id = await addDoc(c, role, pdf());
      expect((await withdraw(c, id)).status).toBe(404);
    }
    const other = await newCase();
    const { documentId } = await json(publish(other, pdf()));
    expect((await withdraw(c, documentId)).status).toBe(404);
    expect(await shared(other)).toHaveLength(1);
    const left = await db
      .select()
      .from(claimDocuments)
      .where(eq(claimDocuments.claimId, c.id));
    expect(left).toHaveLength(3);
  });
});

describe('who may', () => {
  it('not the caller, the law firm or the client', async () => {
    const c = await newCase();
    const { documentId } = await json(publish(c, pdf()));
    for (const who of ['caller', 'firm', c.who]) {
      expect((await publish(c, pdf(), {}, who)).status).toBe(403);
      expect((await withdraw(c, documentId, 'x', who)).status).toBe(403);
      expect(
        (await get(who, `/api/admin/account-files/claims/${c.id}`)).status
      ).toBe(403);
    }
    expect(await shared(c)).toHaveLength(1);
  });

  it('on a closed case only a manager', async () => {
    const c = await newCase();
    const { documentId } = await json(publish(c, pdf()));
    await db
      .update(claimsTable)
      .set({ status: 'completed' })
      .where(eq(claimsTable.id, c.id));
    expect((await publish(c, pdf(), {}, 'case')).status).toBe(403);
    expect((await withdraw(c, documentId, 'x', 'case')).status).toBe(403);
    expect((await state(c, 'case')).files).toHaveLength(1);
    expect((await publish(c, pdf())).status).toBe(200);
    expect((await withdraw(c, documentId)).status).toBe(200);
  });

  it('a client’s link opens only a published file of their own claim', async () => {
    const c = await newCase();
    const other = await newCase();
    const { documentId } = await json(publish(c, pdf()));
    const passport = await addDoc(c, 'passport', pdf());
    const link = (userId: string, doc: string, claimId = c.id, s = 900) =>
      fileLinkUrl({ kind: 'client', userId, claimId, documentId: doc }, 'k', s);
    stored.set('k', pdf());
    expect((await open(link(ids[c.who], documentId))).status).toBe(200);
    expect((await open(link(ids[other.who], documentId))).status).toBe(403);
    expect((await open(link(ids[c.who], passport))).status).toBe(403);
    expect((await open(link(ids[c.who], documentId, c.id, -1))).status).toBe(
      410
    );
  });

  it('staff looking at the account get a staff link', async () => {
    const c = await newCase();
    await publish(c, pdf());
    const panel = await withFileAudience(
      {
        kind: 'staff',
        userId: ids.manager,
        staffRole: 'manager',
        claimId: c.id,
      },
      () => ClientUpdatesService.getAccountCase(ids[c.who])
    );
    const entry = panel!.documents.find((d) => d.role === 'account_file')!;
    expect((await open(entry.url!)).status).toBe(200);
    expect((await state(c)).files[0].opened).toBe(0);
  });
});

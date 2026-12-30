/**
 * The portal's claim page against PostgreSQL: "Enthaltene Dokumente" is what
 * the pack contains, "Downloads" is every time the pack was really fetched
 * (staging test, 30 Dec 2026).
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
import { Hono } from 'hono';
import { eq, inArray } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { db } from '../utils/db';
import * as s3 from '../utils/s3';
import { AuthService } from '../utils/auth';
import { currentFileAudience, fileLinkUrl } from '../utils/file-link';
import {
  auditLogs,
  documents,
  lawFirmMembers,
  lawFirms,
  users,
} from '../drizzle/schema/shared';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import {
  earlierDownloads,
  packContentLabels,
} from '../../../../apps/admin/lib/portal/labels';
import { LawFirmService } from '../services/law-firm';
import files from './files';
import lawFirm from './law-firm';

const tag = `pp${Math.random().toString(36).slice(2, 8)}`;
const app = new Hono();
app.route('/api/law-firm', lawFirm);
app.route('/api/files', files);

const userIds: string[] = [];
const claimIds: string[] = [];
const docIds: string[] = [];
let firmId = '';
let clientId = '';
let email = '';
let token = '';
let memberId = '';
let staffToken = '';
let staffId = '';
let pdf: Buffer;

async function makeUser(role: string) {
  const [u] = await db
    .insert(users)
    .values({
      email: `${tag}-${role}@example.com`,
      emailVerified: true,
      authProvider: 'magic_link',
      role,
    })
    .returning();
  userIds.push(u.id);
  return u;
}

async function makeClaim(roles: string[]) {
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId: clientId,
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
      lawFirmRef: `${tag}-1`,
      lawFirmAssignedAt: new Date(),
      lawFirmReleasedAt: new Date(),
      submittedAt: new Date(),
    })
    .returning();
  claimIds.push(claim.id);
  for (const role of roles) await attach(claim.id, role);
  return claim.id;
}

async function attach(claimId: string, role: string) {
  const [d] = await db
    .insert(documents)
    .values({
      userId: clientId,
      fileName: `${role}.pdf`,
      fileType: 'application/pdf',
      fileSize: 100,
      s3Key: `test/${tag}/${role}.pdf`,
      documentType: role,
    })
    .returning();
  docIds.push(d.id);
  await db
    .insert(claimDocuments)
    .values({ claimId, documentId: d.id, documentRole: role });
}

const call = async (path: string, init: RequestInit = {}, as = token) => {
  const res = await app.request(`/api/law-firm/claims/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${as}`,
      'Content-Type': 'application/json',
    },
  });
  const body = (await res.json()) as any;
  expect(res.status, JSON.stringify(body)).toBe(200);
  return body;
};
const packLink = async (id: string, as = token) =>
  new URL((await call(`${id}/package`, {}, as)).downloadUrl).pathname;
const keysOf = (docs: { key: string }[]) => docs.map((d) => d.key);

beforeAll(async () => {
  const doc = await PDFDocument.create();
  doc.addPage([400, 300]).drawText('Specimen');
  pdf = Buffer.from(await doc.save());
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Firm ${tag}`, active: true })
    .returning();
  firmId = firm.id;
  clientId = (await makeUser('user')).id;
  const member = await makeUser('law_firm');
  email = member.email;
  const staff = await makeUser('admin');
  staffId = staff.id;
  const [membership] = await db
    .insert(lawFirmMembers)
    .values([
      { lawFirmId: firmId, userId: member.id },
      { lawFirmId: firmId, userId: staff.id },
    ])
    .returning();
  memberId = membership.id;
  const signIn = (u: typeof member) =>
    AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role: u.role!,
      mfa: Math.floor(Date.now() / 1000),
    }).accessToken;
  token = signIn(member);
  staffToken = signIn(staff);
});

beforeEach(() => {
  vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined);
  vi.spyOn(s3, 'downloadFile').mockImplementation(async () => pdf);
  vi.spyOn(s3, 'getPresignedUrl').mockImplementation(
    async (key, expiresIn = 3600, name) =>
      fileLinkUrl(currentFileAudience()!, key, expiresIn, name)
  );
  vi.spyOn(s3, 'openFile').mockImplementation(async (_key, opts) => ({
    stream: opts?.headersOnly
      ? null
      : (new Blob(['%PDF']).stream() as ReadableStream),
    size: 4,
    contentType: 'application/pdf',
  }));
});
afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(documents).where(inArray(documents.id, docIds));
  await db.delete(auditLogs).where(inArray(auditLogs.resourceId, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(lawFirmMembers).where(eq(lawFirmMembers.lawFirmId, firmId));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('Enthaltene Dokumente', () => {
  for (const payslip of [false, true])
    it(`lists the pack's own contents ${payslip ? 'with' : 'without'} a payslip`, async () => {
      const id = await makeClaim([
        'passport',
        'certified_id_form',
        ...(payslip ? ['payslip'] : []),
      ]);
      // Before the pack exists, after it, and again after a new number.
      const before = (await call(id)).claim;
      expect(before.pack.frozen).toBe(false);
      await call(`${id}/package`);
      const built = (await call(id)).claim;
      expect(built.pack.frozen).toBe(true);
      await call(`${id}/reference`, {
        method: 'PUT',
        body: JSON.stringify({ lawFirmRef: `${tag}-2` }),
      });
      const renumbered = (await call(id)).claim;
      expect(renumbered.pack.frozen).toBe(false);

      const inPack = built.pack.manifest.documents;
      expect(keysOf(inPack)).toEqual([
        'cover',
        'v0901',
        'a1310',
        'poa',
        'a1002',
        'reply',
        ...(payslip ? ['payslip'] : []),
        'id',
      ]);
      const listed = packContentLabels({
        pack: { documents: inPack },
      });
      expect(listed.includes('Kopie der Gehaltsabrechnung')).toBe(payslip);
      for (const claim of [before, built, renumbered])
        expect(packContentLabels(claim)).toEqual(listed);
    });

  it('names no documents while the data for the pack is missing', async () => {
    const id = await makeClaim(['passport']);
    await db
      .update(claimsTable)
      .set({ passportNumber: null })
      .where(eq(claimsTable.id, id));
    const { claim } = await call(id);
    expect(claim.pack.documents).toBeNull();
    expect(packContentLabels(claim)).toEqual([]);
  });

  it('keeps the list of the packages that have none of their own', () => {
    expect(packContentLabels({ caseType: 'bav_cashout' })).toHaveLength(3);
    expect(packContentLabels({ caseType: 'vbl_refund' })).toHaveLength(8);
  });
});

describe('Downloads', () => {
  it('lists each fetched pack, newest first, with person and Aktenzeichen', async () => {
    const id = await makeClaim(['passport']);
    const shown = async () => (await call(id)).downloads as any[];

    const first = await packLink(id);
    expect(await shown()).toEqual([]);
    expect((await app.request(first, { method: 'HEAD' })).status).toBe(200);
    expect(await shown()).toEqual([]);

    expect((await app.request(first)).status).toBe(200);
    await call(`${id}/reference`, {
      method: 'PUT',
      body: JSON.stringify({ lawFirmRef: `${tag}-2` }),
    });
    expect((await app.request(await packLink(id))).status).toBe(200);
    // Handed out, never opened.
    await packLink(id);

    const list = await shown();
    expect(list.map((d) => [d.by, d.lawFirmRef])).toEqual([
      [email, `${tag}-2`],
      [email, `${tag}-1`],
    ]);
    expect(Date.parse(list[0].createdAt)).toBeGreaterThan(
      Date.parse(list[1].createdAt)
    );
  });

  it('counts a repeated download, not a file that is gone', async () => {
    const id = await makeClaim(['passport']);
    const link = await packLink(id);
    await app.request(link);
    await app.request(link);
    vi.mocked(s3.openFile).mockResolvedValue(null);
    expect((await app.request(link)).status).toBe(404);
    expect((await call(id)).downloads).toHaveLength(2);
  });

  it('lists the last ten and counts the rest', async () => {
    const id = await makeClaim(['passport']);
    const link = await packLink(id);
    expect((await call(id)).downloadsTotal).toBe(0);
    for (let i = 0; i < 11; i++) await app.request(link);
    const page = await call(id);
    expect(page.downloads).toHaveLength(10);
    expect(page.downloadsTotal).toBe(11);
    expect(earlierDownloads(10, 10)).toBeNull();
    expect(earlierDownloads(10, 11)).toBe('und 1 früherer Download');
    expect(earlierDownloads(10, 13)).toBe('und 3 frühere Downloads');
  });

  // Last: it removes the member.
  it('names ATLAES for staff, and the member also after a removal', async () => {
    const id = await makeClaim(['passport']);
    // A row from before the role was noted.
    await db.insert(auditLogs).values({
      userId: staffId,
      action: 'law_firm_package_downloaded',
      resource: 'claim',
      resourceId: id,
      details: { firmId, kind: 'package', lawFirmRef: `${tag}-0` },
      createdAt: new Date(Date.now() - 60_000),
    });
    await app.request(await packLink(id));
    await app.request(await packLink(id, staffToken));
    const by = async (as: string) =>
      (await call(id, {}, as)).downloads.map((d: any) => d.by);
    expect(await by(token)).toEqual(['ATLAES', email, 'ATLAES']);
    await LawFirmService.removeMember(firmId, memberId, staffId);
    expect(await by(staffToken)).toEqual(['ATLAES', email, 'ATLAES']);
  });
});

/**
 * LawFirmService.loadClaimAttachments: the uploads that go into the DRV
 * packs, including the client's certified A1002 ('certified_id_form'),
 * which replaces the pre-filled download in the pack.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'crypto';
import { asc, desc, eq, inArray } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';

// A PDF per S3 key whose page count tells the files apart.
const pages: Record<string, number> = {};
const s3 = vi.hoisted(() => ({
  uploadFile: vi.fn(async () => undefined),
  downloadFile: vi.fn(async (key: string) => {
    const doc = await PDFDocument.create();
    // The width names the file, for the order of the pages.
    for (let i = 0; i < (pages[key] ?? 1); i++)
      doc.addPage([400 + (pages[key] ?? 1), 300]);
    return Buffer.from(await doc.save());
  }),
  getPresignedUrl: vi.fn(async (key: string) => `https://s3.test/${key}`),
  deleteFile: vi.fn(async () => undefined),
}));

import { db } from '../utils/db';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import { clientTaskDocuments } from '../drizzle/schema/client-updates';
import { documents, users } from '../drizzle/schema/shared';
import { putCurrentDocument } from './claim-document-versions';

// isolate: false, so load law-firm fresh with the S3 stub (see
// law-firm-vbl-pack.db.test.ts).
async function lawFirmWithS3Stub() {
  vi.resetModules();
  vi.doMock('../utils/s3', () => s3);
  return (await import('./law-firm')).LawFirmService;
}

const tag = Math.random().toString(36).slice(2, 8);
const ids: { user?: string; claim?: string; docs: string[] } = { docs: [] };

afterAll(async () => {
  if (ids.claim)
    await db.delete(claimsTable).where(eq(claimsTable.id, ids.claim));
  if (ids.docs.length)
    await db.delete(documents).where(inArray(documents.id, ids.docs));
  if (ids.user) await db.delete(users).where(eq(users.id, ids.user));
});

async function attach(role: string, pageCount: number, createdAt: Date) {
  const key = `test/${tag}/${role}-${pageCount}.pdf`;
  pages[key] = pageCount;
  const [d] = await db
    .insert(documents)
    .values({
      userId: ids.user!,
      fileName: `${role}.pdf`,
      fileType: 'application/pdf',
      fileSize: 100,
      s3Key: key,
      documentType: role,
    })
    .returning();
  ids.docs.push(d.id);
  await db.insert(claimDocuments).values({
    claimId: ids.claim!,
    documentId: d.id,
    documentRole: role,
    createdAt,
  });
  return d.id;
}

describe('LawFirmService.loadClaimAttachments', () => {
  it('returns the latest certified A1002 upload with the other pack files', async () => {
    const [u] = await db
      .insert(users)
      .values({ email: `attach-${tag}@example.com`, emailVerified: true })
      .returning();
    ids.user = u.id;
    const [claim] = await db
      .insert(claimsTable)
      .values({ userId: u.id, caseType: 'drv_refund', status: 'submitted' })
      .returning();
    ids.claim = claim.id;

    await attach('passport', 1, new Date('2026-12-01T10:00:00Z'));
    // A first certified upload, replaced by a newer one.
    await attach('certified_id_form', 2, new Date('2026-12-02T10:00:00Z'));
    await attach('certified_id_form', 3, new Date('2026-12-03T10:00:00Z'));

    // Two pages the client sent one by one for the same request, beside an
    // older file nobody replaced.
    await attach('payslip', 4, new Date('2026-12-02T10:00:00Z'));
    const customerTaskId = randomUUID();
    for (const [n, round] of [
      [5, 1],
      [6, 2],
      [7, 2],
    ])
      await db.insert(clientTaskDocuments).values({
        claimId: claim.id,
        customerTaskId,
        documentId: await attach(
          'payslip',
          n,
          new Date(`2026-12-0${n}T10:00:00Z`)
        ),
        uploadedBy: u.id,
        round,
      });

    const LawFirmService = await lawFirmWithS3Stub();
    const docs = await LawFirmService.loadClaimAttachments(claim.id);
    vi.doUnmock('../utils/s3');
    vi.resetModules();

    const count = async (b: Uint8Array | null) =>
      b ? (await PDFDocument.load(b)).getPageCount() : 0;
    expect(await count(docs.passport)).toBe(1);
    expect(await count(docs.certifiedA1002)).toBe(3);
    expect(await count(docs.payslip)).toBe(6 + 7);
    expect(docs.abmeldung).toBeNull();
  });

  it('keeps the pages of an accepted request as the client sent them', async () => {
    const claimId = ids.claim!;
    await db.delete(claimDocuments).where(eq(claimDocuments.claimId, claimId));
    const customerTaskId = randomUUID();
    const sent: string[] = [];
    for (const n of [1, 2, 3, 4]) {
      const documentId = await attach('payslip', n, new Date());
      sent.push(documentId);
      await db.insert(clientTaskDocuments).values({
        claimId,
        customerTaskId,
        documentId,
        uploadedBy: ids.user!,
        createdAt: new Date(Date.UTC(2026, 11, 10, 9, n)),
      });
    }
    // Put in place in one go, as staff accept them.
    await db.delete(claimDocuments).where(eq(claimDocuments.claimId, claimId));
    await db.transaction(async (tx: any) => {
      for (const documentId of sent)
        await putCurrentDocument(tx, {
          claimId,
          role: 'payslip',
          documentId,
          by: null,
          reason: 'test',
          keep: sent,
        });
    });
    // Every other list of the claim's documents goes by this time.
    const inPlace = await db
      .select({ id: claimDocuments.documentId })
      .from(claimDocuments)
      .where(eq(claimDocuments.claimId, claimId))
      .orderBy(asc(claimDocuments.createdAt), desc(claimDocuments.id));
    expect(inPlace.map((d: { id: string }) => d.id)).toEqual(sent);
    const times = await db
      .selectDistinct({ at: claimDocuments.createdAt })
      .from(claimDocuments)
      .where(eq(claimDocuments.claimId, claimId));
    expect(times).toHaveLength(4);

    const LawFirmService = await lawFirmWithS3Stub();
    const { payslip } = await LawFirmService.loadClaimAttachments(claimId);
    vi.doUnmock('../utils/s3');
    vi.resetModules();
    const pdf = await PDFDocument.load(payslip!);
    const order = pdf.getPages().map((p) => p.getWidth() - 400);
    expect(order).toEqual([1, 2, 2, 3, 3, 3, 4, 4, 4, 4]);
  });
});

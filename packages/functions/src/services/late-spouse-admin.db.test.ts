/** The late spouse on the admin claim page, against PostgreSQL. */
import { afterAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import {
  claimDocuments,
  claimsTable,
  claimWorkflowStates,
} from '../drizzle/schema/claims';
import { auditLogs, documents, users } from '../drizzle/schema/shared';
import { ClaimsApplicationService } from './claims-application';
import { ClaimReviewService } from './claim-review';
import { getLateSpouse } from './late-spouse-admin';

const tag = Math.random().toString(36).slice(2, 8);
const userIds: string[] = [];
const claimIds: string[] = [];

async function newClaim(fields: Record<string, unknown>) {
  const [u] = await db
    .insert(users)
    .values({
      email: `late-spouse-${tag}-${userIds.length}@example.com`,
      emailVerified: true,
      authProvider: 'magic_link',
    })
    .returning();
  userIds.push(u.id);
  const claim = await ClaimsApplicationService.createClaim(
    u.id,
    undefined,
    'drv_refund'
  );
  claimIds.push(claim.id);
  await db
    .update(claimsTable)
    // Certified A1002 not part of these cases (services/orders.ts).
    .set({ orderFlow: null, ...fields } as any)
    .where(eq(claimsTable.id, claim.id));
  return { claimId: claim.id, userId: u.id };
}

async function attach(
  c: { claimId: string; userId: string },
  role: string,
  ocrData: unknown,
  createdAt = new Date()
) {
  const [d] = await db
    .insert(documents)
    .values({
      userId: c.userId,
      fileName: `${role}.pdf`,
      fileType: 'application/pdf',
      fileSize: 10,
      s3Key: `documents/${tag}/${role}-${createdAt.getTime()}`,
      documentType: role,
      ocrData,
      status: 'completed',
    })
    .returning();
  await db.insert(claimDocuments).values({
    claimId: c.claimId,
    documentId: d.id,
    documentRole: role,
    createdAt,
  });
  return d.id;
}

const lateSpouse = {
  firstName: 'Thabo',
  lastName: 'Mokoena',
  dateOfBirth: '1961-04-02',
  placeOfBirth: 'Durban',
  nationality: 'South Africa',
  gender: 'male' as const,
  dateOfDeath: '2025-11-03',
  causeUnknown: true,
  deathFromAccident: false,
  svNummer: '12 020461 M 001',
};

afterAll(async () => {
  if (claimIds.length) {
    await db
      .delete(claimDocuments)
      .where(inArray(claimDocuments.claimId, claimIds));
    await db
      .delete(claimWorkflowStates)
      .where(inArray(claimWorkflowStates.claimId, claimIds));
    await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  }
  if (userIds.length) {
    await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
    await db.delete(documents).where(inArray(documents.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
  }
});

describe('late spouse on the admin claim page', () => {
  it('shows confirmed values next to the documents and flags differences', async () => {
    const c = await newClaim({
      claimType: 'surviving_spouse',
      lateSpouse,
      marriageCertificateIssueDate: '2025-12-01',
    });
    await attach(c, 'death_certificate', {
      firstName: 'THABO',
      lastName: 'Mokoena',
      dateOfBirth: '1961-02-04',
      dateOfDeath: '2025-11-03',
      placeOfDeath: 'Pretoria',
      causeOfDeath: '',
    });
    const old = new Date(Date.now() - 60_000);
    await attach(c, 'deceased_passport', { lastName: 'Outdated' }, old);
    const passportId = await attach(c, 'deceased_passport', {
      lastName: 'Mokoena',
      nationality: 'South African',
      dateOfBirth: '1961-04-02',
      passportNumber: 'A0000000',
    });
    await attach(c, 'marriage_certificate', { marriageDate: '1990-06-16' });

    const s = await getLateSpouse(c.claimId);
    expect(s.applicable).toBe(true);
    expect(s.fields.filter((f) => f.differs).map((f) => f.key)).toEqual([
      'dateOfBirth',
    ]);
    expect(s.fields.find((f) => f.key === 'dateOfBirth')).toMatchObject({
      confirmed: '1961-04-02',
      deathCertificate: '1961-02-04',
      passport: '1961-04-02',
    });
    expect(s).toMatchObject({
      causeUnknown: true,
      deathFromAccident: false,
      svNummer: '12 020461 M 001',
      placeOfDeath: 'Pretoria',
      passportNumber: 'A0000000',
      marriageCertificateIssueDate: '2025-12-01',
      marriageDate: '1990-06-16',
      missing: [],
    });
    expect(s.documents).toHaveLength(3);
    expect(
      s.documents.find((d) => d.role === 'deceased_passport')?.documentId
    ).toBe(passportId);
    expect(s.notes).toEqual([
      'Cause of death unknown: check the death certificate before filing.',
      'Date of birth differs between the death certificate and the late spouse’s passport.',
    ]);
  });

  it('lists what is missing on an empty survivor draft', async () => {
    const c = await newClaim({ claimType: 'surviving_spouse' });
    const s = await getLateSpouse(c.claimId);
    expect(s.applicable).toBe(true);
    expect(s.deathFromAccident).toBeNull();
    expect(s.missing).toContain('Date of death is required');
    expect(s.missing).toContain('Death certificate is required');
  });

  it('does not apply to other claims and refuses an unknown one', async () => {
    const c = await newClaim({ firstName: 'Own' });
    expect((await getLateSpouse(c.claimId)).applicable).toBe(false);
    await expect(
      getLateSpouse('00000000-0000-4000-8000-000000000000')
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe('the ATLAES check of a surviving-spouse claim', () => {
  it('never releases an approved claim to the firm', async () => {
    const c = await newClaim({
      claimType: 'surviving_spouse',
      status: 'submitted',
      handlingRoute: 'law_firm',
      reviewStatus: 'pending',
    });
    const before = await ClaimReviewService.getState(c.claimId);
    expect(before.packByHand).toBe(true);
    expect(before.checklist.map((i) => i.key)).not.toContain('abmeldung');

    const r = await ClaimReviewService.approve(c.claimId, c.userId, {
      checklist: { passport: true, marriage_certificate: true },
    });
    expect(r).toEqual({ released: false, block: 'survivor_pack' });
    const after = await ClaimReviewService.getState(c.claimId);
    expect(after.status).toBe('approved');
    expect(after.release.released).toBe(false);
    expect(after.checked).toEqual({
      passport: true,
      marriage_certificate: true,
    });
  });

  it('asks for a new death certificate, on survivor claims only', async () => {
    const fields = {
      status: 'submitted',
      handlingRoute: 'law_firm',
      reviewStatus: 'pending',
    };
    const survivor = await newClaim({
      ...fields,
      claimType: 'surviving_spouse',
    });
    const own = await newClaim(fields);
    const ask = { message: 'Please send a clearer scan.' };
    await ClaimReviewService.requestCorrection(
      survivor.claimId,
      survivor.userId,
      { ...ask, documentRole: 'death_certificate' }
    );
    const s = await ClaimReviewService.getState(survivor.claimId);
    expect(s.correction?.documentLabel).toBe('Death certificate');
    await expect(
      ClaimReviewService.requestCorrection(own.claimId, own.userId, {
        ...ask,
        documentRole: 'death_certificate',
      })
    ).rejects.toThrow('unknown document type');
  });

  it('puts the uploaded certificate in place of the old one', async () => {
    const c = await newClaim({
      claimType: 'surviving_spouse',
      status: 'submitted',
      handlingRoute: 'law_firm',
      reviewStatus: 'changes_requested',
    });
    await attach(c, 'death_certificate', { lastName: 'Old' });
    const [doc] = await db
      .insert(documents)
      .values({
        userId: c.userId,
        fileName: 'new.pdf',
        fileType: 'application/pdf',
        fileSize: 10,
        s3Key: `documents/${tag}/new`,
        status: 'completed',
      })
      .returning();
    await ClaimReviewService.onCorrectionUploaded(
      c.claimId,
      {
        id: 'task',
        text: 'A clearer scan',
        dueDate: null,
        button: 'Upload',
        contactLogId: null,
        createdAt: new Date().toISOString(),
        source: 'review',
        documentRole: 'death_certificate',
      },
      doc.id,
      c.userId,
      'new.pdf'
    );
    const roles = await db
      .select({ id: claimDocuments.documentId })
      .from(claimDocuments)
      .where(eq(claimDocuments.claimId, c.claimId));
    expect(roles).toEqual([{ id: doc.id }]);
  });
});

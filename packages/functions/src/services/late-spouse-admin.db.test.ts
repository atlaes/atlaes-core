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
    .set(fields as any)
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

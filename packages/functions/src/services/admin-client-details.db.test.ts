/**
 * Ops tools on the admin claim page, against PostgreSQL:
 * - attaching a client's Abmeldebestätigung to a GPR claim (OCR fills the
 *   empty pack fields, the client sees the file in their account);
 * - changing a client's current address, phone and account e-mail.
 * S3 and the Mistral OCR call are stubbed.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';

vi.mock('./abmeldung-ocr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./abmeldung-ocr')>()),
  extractAbmeldungData: vi.fn(),
}));

import { db } from '../utils/db';
import {
  claimDocuments,
  claimsTable,
  claimWorkflowStates,
} from '../drizzle/schema/claims';
import { auditLogs, documents, users } from '../drizzle/schema/shared';
import { ClaimsApplicationService } from './claims-application';
import { extractAbmeldungData } from './abmeldung-ocr';
import * as s3 from '../utils/s3';
import { AbmeldungAdminService } from './abmeldung-admin';
import {
  ClientDetailsService,
  clientDetailsSchema,
} from './client-details-admin';
import { ClientUpdatesService } from './client-updates';

// A spy, not vi.mock: test files share one module graph (isolate: false).
vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined as never);
vi.spyOn(s3, 'getPresignedUrl').mockResolvedValue('https://s3.example/file');
const ocr = vi.mocked(extractAbmeldungData);
const tag = Math.random().toString(36).slice(2, 8);
const userIds: string[] = [];

async function newUser(role = 'user') {
  const [u] = await db
    .insert(users)
    .values({
      email: `ops-tools-${tag}-${userIds.length}@example.com`,
      emailVerified: true,
      authProvider: 'magic_link',
      role,
    })
    .returning();
  userIds.push(u.id);
  return u;
}

async function claimFor(
  userId: string,
  caseType: 'drv_refund' | 'bav_cashout',
  fields: Record<string, unknown> = {}
) {
  const claim = await ClaimsApplicationService.createClaim(
    userId,
    undefined,
    caseType
  );
  await db
    .update(claimsTable)
    .set({
      firstName: 'Juan',
      lastName: 'Specimen',
      currentAddressLine1: '1 Specimen Street',
      currentPostalCode: '1000',
      currentCity: 'Sample City',
      currentCountry: 'PH',
      ...fields,
    } as any)
    .where(eq(claimsTable.id, claim.id));
  return claim.id;
}

const certificate = () =>
  new File([Buffer.from('%PDF-1.4 test')], 'abmeldung.pdf', {
    type: 'application/pdf',
  });

const READ = {
  streetAddress: 'Bergmannstraße 21',
  postalCode: '10961',
  city: 'Berlin',
  moveOutDate: '2025-06-30',
};

beforeEach(() => {
  ocr.mockReset();
});

afterAll(async () => {
  vi.restoreAllMocks();
  if (!userIds.length) return;
  const claimIds = (
    await db
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(inArray(claimsTable.userId, userIds))
  ).map((c) => c.id);
  if (claimIds.length) {
    await db
      .delete(claimDocuments)
      .where(inArray(claimDocuments.claimId, claimIds));
    await db
      .delete(claimWorkflowStates)
      .where(inArray(claimWorkflowStates.claimId, claimIds));
    await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  }
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(documents).where(inArray(documents.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('ops attach the Abmeldebestätigung', () => {
  it('fills the empty pack fields, keeps typed ones, and shows it to the client', async () => {
    const admin = await newUser('admin');
    const client = await newUser();
    const claimId = await claimFor(client.id, 'drv_refund', {
      germanCity: 'Hamburg',
      status: 'submitted',
    });
    ocr.mockResolvedValue({ success: true, data: READ });

    const result = await AbmeldungAdminService.attach(
      claimId,
      admin.id,
      certificate()
    );
    expect(result.read).toEqual(READ);
    expect(result.filled.sort()).toEqual(
      ['germanPostalCode', 'germanStreet', 'moveOutDate'].sort()
    );
    expect(result.packNote).toMatch(/already had a value/);

    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));
    expect(claim.germanStreet).toBe('Bergmannstraße 21');
    expect(claim.germanPostalCode).toBe('10961');
    expect(claim.germanCity).toBe('Hamburg');
    expect(claim.moveOutDate).toBe('2025-06-30');
    expect(claim.abmeldungMethod).toBe('uploaded');

    // The client's document: owned by them, role abmeldung.
    const [doc] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, result.documentId));
    expect(doc.userId).toBe(client.id);
    const [link] = await db
      .select()
      .from(claimDocuments)
      .where(eq(claimDocuments.documentId, doc.id));
    expect(link.documentRole).toBe('abmeldung');

    const panel = await ClientUpdatesService.getAccountCase(client.id);
    expect(
      panel?.documents.some(
        (d) => d.id === doc.id && d.role === 'abmeldung' && d.url
      )
    ).toBe(true);

    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.userId, admin.id),
          eq(auditLogs.action, 'claim_abmeldung_attached')
        )
      );
    expect(audit.resourceId).toBe(claimId);
  });

  it('refuses a file that is not a certificate, and non-DRV claims', async () => {
    const admin = await newUser('admin');
    const client = await newUser();
    const drv = await claimFor(client.id, 'drv_refund');
    ocr.mockResolvedValue({
      success: false,
      reason: 'not_deregistration_certificate',
      error: 'no',
    });
    await expect(
      AbmeldungAdminService.attach(drv, admin.id, certificate())
    ).rejects.toMatchObject({ status: 400 });

    const bav = await claimFor((await newUser()).id, 'bav_cashout');
    await expect(
      AbmeldungAdminService.attach(bav, admin.id, certificate())
    ).rejects.toMatchObject({ status: 409 });

    const docs = await db
      .select()
      .from(claimDocuments)
      .where(inArray(claimDocuments.claimId, [drv, bav]));
    expect(docs).toEqual([]);
  });

  it('keeps the file when OCR is unavailable, and leaves a frozen pack alone', async () => {
    const admin = await newUser('admin');
    const client = await newUser();
    const claimId = await claimFor(client.id, 'drv_refund');
    // Staff know the paper better than a check that is not sure.
    ocr.mockResolvedValueOnce({
      success: false,
      reason: 'not_deregistration_certificate',
      unsure: true,
    });
    expect(
      (await AbmeldungAdminService.attach(claimId, admin.id, certificate()))
        .read
    ).toBeNull();
    ocr.mockResolvedValue({ success: false, reason: 'unavailable' });
    const unread = await AbmeldungAdminService.attach(
      claimId,
      admin.id,
      certificate()
    );
    expect(unread.read).toBeNull();
    expect(unread.filled).toEqual([]);
    expect(unread.packNote).toMatch(/could not be read/);

    const frozenClaim = await claimFor((await newUser()).id, 'drv_refund', {
      handlingRoute: 'law_firm',
      submissionPackS3Key: 'packs/frozen.pdf',
    });
    ocr.mockResolvedValue({ success: true, data: READ });
    const frozen = await AbmeldungAdminService.attach(
      frozenClaim,
      admin.id,
      certificate()
    );
    expect(frozen.filled).toEqual([]);
    expect(frozen.packNote).toMatch(/law firm has downloaded/);
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, frozenClaim));
    expect(claim.germanStreet).toBeNull();
  });
});

describe('ops change client details', () => {
  it('changes address, phone and account e-mail with an audit trail', async () => {
    const admin = await newUser('admin');
    const client = await newUser();
    const claimId = await claimFor(client.id, 'drv_refund');
    const newEmail = `moved-${tag}@example.com`;

    // As the route parses it: e-mail lower-cased, country code upper-cased.
    const input = clientDetailsSchema.parse({
      email: ` ${newEmail.toUpperCase()} `,
      phone: '+61 400 000 000',
      currentAddressLine1: '5 New Road',
      currentCity: 'Sydney',
      currentPostalCode: '2000',
      currentCountry: 'au',
    });
    const state = await ClientDetailsService.update(claimId, admin.id, input);
    expect(state.values).toMatchObject({
      email: newEmail,
      phone: '+61 400 000 000',
      currentAddressLine1: '5 New Road',
      currentCity: 'Sydney',
      currentPostalCode: '2000',
      currentCountry: 'AU',
    });

    const [u] = await db.select().from(users).where(eq(users.id, client.id));
    expect(u.email).toBe(newEmail);
    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.userId, admin.id),
          eq(auditLogs.action, 'claim_client_details_updated')
        )
      );
    expect(audit.details).toMatchObject({
      before: { currentCity: 'Sample City', currentCountry: 'PH' },
      after: { currentCity: 'Sydney', email: newEmail },
    });
    const timeline = await db
      .select()
      .from(claimWorkflowStates)
      .where(eq(claimWorkflowStates.claimId, claimId));
    expect(
      timeline.some(
        (t) =>
          (t.metadata as any)?.action === 'client_details_update' &&
          (t.metadata as any)?.addressChanged === true
      )
    ).toBe(true);
  });

  it('validates the input', () => {
    expect(
      clientDetailsSchema.safeParse({ currentCountry: 'Australia' }).success
    ).toBe(false);
    expect(clientDetailsSchema.safeParse({ email: 'nope' }).success).toBe(
      false
    );
    expect(clientDetailsSchema.safeParse({ currentCity: ' ' }).success).toBe(
      false
    );
    expect(clientDetailsSchema.safeParse({ name: 'x' }).success).toBe(false);
  });

  it('refuses an e-mail another account uses, and staff accounts', async () => {
    const admin = await newUser('admin');
    const client = await newUser();
    const other = await newUser();
    const claimId = await claimFor(client.id, 'drv_refund');
    await expect(
      ClientDetailsService.update(claimId, admin.id, { email: other.email })
    ).rejects.toMatchObject({ status: 409 });

    const staffClaim = await claimFor(admin.id, 'drv_refund');
    await expect(
      ClientDetailsService.update(staffClaim, admin.id, {
        email: `x-${tag}@example.com`,
      })
    ).rejects.toMatchObject({ status: 409 });

    const [u] = await db.select().from(users).where(eq(users.id, client.id));
    expect(u.email).toBe(client.email);
  });

  it('warns when the DRV pack is already with the law firm', async () => {
    const admin = await newUser('admin');
    const client = await newUser();
    const claimId = await claimFor(client.id, 'drv_refund', {
      handlingRoute: 'law_firm',
      submissionPackS3Key: 'packs/frozen.pdf',
    });
    const state = await ClientDetailsService.update(claimId, admin.id, {
      currentCity: 'Melbourne',
    });
    expect(state.values.currentCity).toBe('Melbourne');
    // One instruction, the one of the task; a person contacts the firm.
    expect(state.packNote).toMatch(/replace the pack/);
    expect(state.packNote).not.toMatch(/tell the law firm/);
  });
});

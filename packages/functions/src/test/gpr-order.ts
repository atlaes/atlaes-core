/** Made-up GPR clients and claims up to and after the order, for db tests. */
import { eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { claimsTable } from '../drizzle/schema/claims';
import {
  auditLogs,
  documents,
  signatures,
  users,
} from '../drizzle/schema/shared';
import { leads } from '../drizzle/schema/leads';
import { ClaimsApplicationService } from '../services/claims-application';

export interface TestClaim {
  user: { id: string; email: string };
  claimId: string;
}

const PASSPORT_READ = {
  firstName: 'Juan',
  lastName: 'Specimen',
  dateOfBirth: '1985-11-03',
  gender: 'male',
  placeOfBirth: 'Sample City',
  nationality: 'PHL',
  passportNumber: 'P0000000A',
  passportIssueDate: '2020-01-01',
  passportExpiryDate: '2030-01-01',
};
const STEPS = [
  'claimType',
  'passportUpload',
  'currentAddress',
  'lastAddressInGermany',
  'bankDetails',
  'signDocuments',
  'reviewInformation',
  'finalConfirmation',
] as const;

export function gprOrders(prefix: string) {
  const tag = `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
  const userIds: string[] = [];

  async function newUser(role: 'user' | 'admin' = 'user') {
    const email = `${tag}-${userIds.length}@example.com`;
    const [u] = await db
      .insert(users)
      .values({ email, emailVerified: true, authProvider: 'magic_link', role })
      .returning();
    userIds.push(u.id);
    return { id: u.id as string, email };
  }

  async function upload(userId: string, claimId: string, role: string) {
    const [doc] = await db
      .insert(documents)
      .values({
        userId,
        fileName: `${role}.pdf`,
        fileType: 'application/pdf',
        fileSize: 10,
        s3Key: `documents/${userId}/${role}.pdf`,
        documentType: role,
        status: 'completed',
        ocrData: PASSPORT_READ,
      })
      .returning();
    await ClaimsApplicationService.addDocument(
      claimId,
      userId,
      doc.id,
      role as never
    );
    return doc.id as string;
  }

  /** A draft nobody has touched yet. */
  async function draft(): Promise<TestClaim> {
    const user = await newUser();
    const { id } = await ClaimsApplicationService.createClaim(
      user.id,
      undefined,
      'drv_refund'
    );
    return { user, claimId: id };
  }

  /** Everything up to "Confirm your order"; no certified A1002. */
  async function readyToOrder(): Promise<TestClaim> {
    const c = await draft();
    await ClaimsApplicationService.updateClaim(c.claimId, c.user.id, {
      claimType: 'own_refund',
      firstName: 'Juan',
      lastName: 'Specimen',
      dateOfBirth: '1985-11-03',
      gender: 'male',
      placeOfBirth: 'Sample City',
      nationality: 'PHL',
      passportNumber: 'P0000000A',
      currentAddressLine1: '1 Specimen Street',
      currentCity: 'Sample City',
      currentCountry: 'PH',
      germanStreet: 'Musterstraße 1',
      germanCity: 'Berlin',
      moveOutDate: '2024-07-15',
      germanContributionMonths: 38,
      bankDetailsDeferred: true,
      confirmationAccuracyAccepted: true,
      confirmationAuthorizationAccepted: true,
    } as never);
    await upload(c.user.id, c.claimId, 'passport');
    for (const step of STEPS)
      await ClaimsApplicationService.markStepComplete(
        c.claimId,
        c.user.id,
        step
      );
    const [sig] = await db
      .insert(signatures)
      .values({
        userId: c.user.id,
        signatureData: 'data:image/png;base64,iVBORw0KGgo=',
      })
      .returning();
    await ClaimsApplicationService.attachSignature(
      c.claimId,
      c.user.id,
      sig.id
    );
    return c;
  }

  const order = (c: TestClaim) =>
    ClaimsApplicationService.submitClaim(c.claimId, c.user.id, {
      version: '2026-12-17',
      ip: '203.0.113.7',
    });

  /** The free check said: from this day on. */
  async function signUp(c: TestClaim, fileFrom: string) {
    await db.insert(leads).values({
      type: 'gpr-elig-signup',
      email: c.user.email,
      userId: c.user.id,
      result: 'PROCEED_FROM_DATE',
      fileFrom,
    } as never);
  }

  async function cleanUp() {
    if (!userIds.length) return;
    await db.delete(claimsTable).where(inArray(claimsTable.userId, userIds));
    await db.delete(leads).where(inArray(leads.userId, userIds));
    await db.delete(documents).where(inArray(documents.userId, userIds));
    await db.delete(signatures).where(inArray(signatures.userId, userIds));
    await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
  }

  return { newUser, upload, draft, readyToOrder, order, signUp, cleanUp };
}

export const claimRow = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];

/** Requests to one router as this person. */
export function requestsAs(
  path: string,
  router: Hono,
  user: { id: string; email: string },
  role: 'user' | 'admin' = 'user'
) {
  const app = new Hono().route(path, router);
  const token = AuthService.generateTokens({
    userId: user.id,
    email: user.email,
    emailVerified: true,
    role,
  }).accessToken;
  return (sub: string, body?: unknown) =>
    app.request(`${path}${sub}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
}

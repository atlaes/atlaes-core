import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { Hono } from 'hono';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq } from 'drizzle-orm';
import * as schema from '../drizzle/schema';
import { users, profiles, documents, signatures } from '../drizzle/schema/shared';
import { claimsTable, claimWorkflowStates } from '../drizzle/schema/claims';
import claims from './claims';
import { AuthService } from '../utils/auth';
import { claimPersonalInfo, claimCurrentAddress, claimBankDetails, completeClaim } from '../test/fixtures';
import { ClaimPdfService } from '../services/claim-pdf';
import * as s3Utils from '../utils/s3';

// Test database connection
const TEST_DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://vbl_user:vbl_password@localhost:5432/vbl_development';

let testClient: ReturnType<typeof postgres>;
let testDb: ReturnType<typeof drizzle>;
let app: Hono;

// Tracking created test data
const createdUserIds: string[] = [];
const createdClaimIds: string[] = [];

describe('Claims Routes', () => {
  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = 'test-jwt-secret-key-for-testing-purposes-only-32-chars';

    testClient = postgres(TEST_DATABASE_URL, { max: 5 });
    testDb = drizzle(testClient, { schema });

    app = new Hono();
    app.route('/api/claims', claims);
  });

  afterAll(async () => {
    await cleanupTestData();
    await testClient.end();
  });

  beforeEach(async () => {
    // Clear data
  });

  afterEach(async () => {
    await cleanupTestData();
    createdUserIds.length = 0;
    createdClaimIds.length = 0;
  });

  async function cleanupTestData() {
    try {
      for (const claimId of createdClaimIds) {
        await testClient`
          DELETE FROM claims.claim_documents WHERE claim_id = ${claimId}::uuid
        `;
        await testClient`
          DELETE FROM claims.claim_workflow_states WHERE claim_id = ${claimId}::uuid
        `;
        await testClient`
          DELETE FROM claims.claims WHERE id = ${claimId}::uuid
        `;
      }

      for (const userId of createdUserIds) {
        await testClient`
          DELETE FROM claims.claim_documents
          WHERE claim_id IN (SELECT id FROM claims.claims WHERE user_id = ${userId}::uuid)
        `;
        await testClient`
          DELETE FROM claims.claim_workflow_states
          WHERE claim_id IN (SELECT id FROM claims.claims WHERE user_id = ${userId}::uuid)
        `;
        await testClient`
          DELETE FROM claims.claims WHERE user_id = ${userId}::uuid
        `;
        await testClient`
          DELETE FROM shared.audit_logs WHERE user_id = ${userId}::uuid
        `;
        await testClient`
          DELETE FROM shared.signatures WHERE user_id = ${userId}::uuid
        `;
        await testClient`
          DELETE FROM shared.documents WHERE user_id = ${userId}::uuid
        `;
        await testClient`
          DELETE FROM shared.profiles WHERE user_id = ${userId}::uuid
        `;
        await testClient`
          DELETE FROM shared.users WHERE id = ${userId}::uuid
        `;
      }
    } catch (error) {
      console.error('Cleanup error:', error);
    }
  }

  // Helper to make requests
  async function request(
    method: string,
    path: string,
    body?: object,
    headers?: Record<string, string>
  ) {
    const req = new Request(`http://localhost${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    return app.fetch(req);
  }

  // Helper to create test user and get token
  async function createTestUserWithToken(): Promise<{ userId: string; token: string }> {
    const email = `test-claims-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;

    const [user] = await testDb
      .insert(users)
      .values({
        email,
        emailVerified: true,
        authProvider: 'magic_link',
      })
      .returning();

    await testDb.insert(profiles).values({
      userId: user.id,
      firstName: 'Test',
      lastName: 'User',
    });

    createdUserIds.push(user.id);

    const token = AuthService.generateTokens({
      userId: user.id,
      email: user.email,
      emailVerified: true,
    }).accessToken;

    return { userId: user.id, token };
  }

  // Helper to create test document
  async function createTestDocument(userId: string, role: string = 'passport'): Promise<string> {
    const [doc] = await testDb
      .insert(documents)
      .values({
        userId,
        fileName: `test-${role}.pdf`,
        fileType: 'application/pdf',
        fileSize: 1024,
        s3Key: `test/${userId}/${role}.pdf`,
        documentType: role,
        status: 'completed',
      })
      .returning();

    return doc.id;
  }

  // Helper to create test signature
  async function createTestSignature(userId: string): Promise<string> {
    const [sig] = await testDb
      .insert(signatures)
      .values({
        userId,
        signatureData: 'data:image/png;base64,iVBORw0KGgo=',
        isActive: true,
      })
      .returning();

    return sig.id;
  }

  // ============================================================
  // Claim Creation Tests
  // ============================================================

  describe('POST /api/claims', () => {
    it('creates a new claim for authenticated user', async () => {
      const { token } = await createTestUserWithToken();

      const res = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.claim.id).toBeDefined();
      expect(data.claim.status).toBe('draft');
      expect(data.claim.workflowState).toBe('personal_info');

      createdClaimIds.push(data.claim.id);
    });

    it.each([
      [{ entry: 'account' }, 'account'],
      [{ entry: 'email' }, 'email'],
      [{}, 'unknown'],
      // Only the server says that staff did it.
      [{ entry: 'staff' }, 'unknown'],
    ])('records how it was started: %j → %s', async (body, route) => {
      const { token } = await createTestUserWithToken();
      const res = await request('POST', '/api/claims', body, {
        Authorization: `Bearer ${token}`,
      });
      expect(res.status).toBe(200);
      const { claim } = await res.json();
      createdClaimIds.push(claim.id);
      const [event] = await testClient`
        SELECT route FROM shared.service_events WHERE claim_id = ${claim.id}
      `;
      expect(event.route).toBe(route);
    });

    it('creates claim without applicationId', async () => {
      // Note: applicationId has FK constraint to gpr.applications table
      // So we test creation without it (FK violations would fail with 500)
      const { token } = await createTestUserWithToken();

      const res = await request(
        'POST',
        '/api/claims',
        {},
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.claim.applicationId).toBeNull();

      createdClaimIds.push(data.claim.id);
    });

    it('returns 401 without token', async () => {
      const res = await request('POST', '/api/claims');

      expect(res.status).toBe(401);
    });

    it('records the terms version, time and client address', async () => {
      const { userId, token } = await createTestUserWithToken();
      const before = Date.now();

      const res = await request(
        'POST',
        '/api/claims',
        { caseType: 'drv_refund', termsVersion: '2026-12-17' },
        {
          Authorization: `Bearer ${token}`,
          // The ALB appends the real address last; the first is forgeable.
          'X-Forwarded-For': '10.9.9.9, 203.0.113.7',
        }
      );
      const data = (await res.json()) as any;

      expect(res.status).toBe(200);
      createdClaimIds.push(data.claim.id);
      expect(data.claim.termsVersion).toBe('2026-12-17');
      expect(new Date(data.claim.termsAcceptedAt).getTime()).toBeGreaterThanOrEqual(
        before - 1000
      );
      // The address is admin-only.
      expect(data.claim.termsAcceptedIp).toBeUndefined();

      const [row] = await testDb
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, data.claim.id));
      expect(row.termsAcceptedIp).toBe('203.0.113.7');

      const [log] = await testClient`
        SELECT details, ip_address FROM shared.audit_logs
        WHERE user_id = ${userId}::uuid AND action = 'claim_created'
      `;
      expect(log.details.termsVersion).toBe('2026-12-17');
      expect(log.ip_address).toBe('203.0.113.7');
    });

    it('leaves the terms fields empty when no version is sent', async () => {
      const { token } = await createTestUserWithToken();

      const res = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const data = (await res.json()) as any;

      expect(res.status).toBe(200);
      createdClaimIds.push(data.claim.id);
      expect(data.claim.termsVersion).toBeNull();
      expect(data.claim.termsAcceptedAt).toBeNull();
    });

    it('rejects a malformed terms version', async () => {
      const { token } = await createTestUserWithToken();

      const res = await request(
        'POST',
        '/api/claims',
        { termsVersion: '<script>' },
        { Authorization: `Bearer ${token}` }
      );

      expect(res.status).toBe(400);
    });
  });

  // ============================================================
  // Claim Retrieval Tests
  // ============================================================

  describe('GET /api/claims', () => {
    it('returns all claims for authenticated user', async () => {
      const { token } = await createTestUserWithToken();

      // Create a claim first
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Get all claims
      const res = await request('GET', '/api/claims', undefined, {
        Authorization: `Bearer ${token}`,
      });

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(Array.isArray(data.claims)).toBe(true);
      expect(data.claims.length).toBeGreaterThanOrEqual(1);
    });

    it('returns empty array for user with no claims', async () => {
      const { token } = await createTestUserWithToken();

      const res = await request('GET', '/api/claims', undefined, {
        Authorization: `Bearer ${token}`,
      });

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.claims).toEqual([]);
    });

    it('returns 401 without token', async () => {
      const res = await request('GET', '/api/claims');

      expect(res.status).toBe(401);
    });
  });

  describe('GET /api/claims/:id', () => {
    it('returns specific claim for owner', async () => {
      const { token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Get claim
      const res = await request(
        'GET',
        `/api/claims/${createData.claim.id}`,
        undefined,
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.claim.id).toBe(createData.claim.id);
    });

    it('returns 404 for non-existent claim', async () => {
      const { token } = await createTestUserWithToken();
      const fakeId = crypto.randomUUID();

      const res = await request('GET', `/api/claims/${fakeId}`, undefined, {
        Authorization: `Bearer ${token}`,
      });

      expect(res.status).toBe(404);
    });

    it('returns 404 when user does not own claim', async () => {
      const { token: token1 } = await createTestUserWithToken();
      const { token: token2 } = await createTestUserWithToken();

      // Create claim for user 1
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token1}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Try to access as user 2
      const res = await request(
        'GET',
        `/api/claims/${createData.claim.id}`,
        undefined,
        { Authorization: `Bearer ${token2}` }
      );

      expect(res.status).toBe(404);
    });
  });

  // ============================================================
  // Claim Update Tests
  // ============================================================

  describe('PUT /api/claims/:id', () => {
    it('updates claim with personal info', async () => {
      const { token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Update claim
      const res = await request(
        'PUT',
        `/api/claims/${createData.claim.id}`,
        claimPersonalInfo,
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.claim.firstName).toBe(claimPersonalInfo.firstName);
      expect(data.claim.lastName).toBe(claimPersonalInfo.lastName);
      expect(data.claim.claimType).toBe(claimPersonalInfo.claimType);
    });

    it('refuses a move-out date in the future (phone pickers ignore max)', async () => {
      const { token } = await createTestUserWithToken();
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const { claim } = await createRes.json();
      createdClaimIds.push(claim.id);
      const put = (moveOutDate: string) =>
        request('PUT', `/api/claims/${claim.id}`, { moveOutDate }, {
          Authorization: `Bearer ${token}`,
        });
      const future = new Date(Date.now() + 3 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      expect((await put(future)).status).toBe(400);
      expect((await put('2025-06-30')).status).toBe(200);
    });

    it('keeps the late spouse apart from the surviving spouse', async () => {
      const { token } = await createTestUserWithToken();
      const auth = { Authorization: `Bearer ${token}` };
      const createRes = await request(
        'POST',
        '/api/claims',
        { caseType: 'drv_refund' },
        auth
      );
      const { claim } = await createRes.json();
      createdClaimIds.push(claim.id);

      const lateSpouse = {
        firstName: 'Thabo',
        lastName: 'Mokoena',
        dateOfBirth: '1961-04-02',
        dateOfDeath: '2025-11-03',
        causeUnknown: true,
        deathFromAccident: null,
      };
      const res = await request(
        'PUT',
        `/api/claims/${claim.id}`,
        {
          claimType: 'surviving_spouse',
          firstName: 'Naledi',
          lastName: 'Nkosi',
          lateSpouse,
          marriageCertificateIssueDate: '2025-12-01',
        },
        auth
      );
      const data = await res.json();
      expect(res.status).toBe(200);
      expect(data.claim.firstName).toBe('Naledi');
      expect(data.claim.lateSpouse).toEqual(lateSpouse);
      expect(data.claim.marriageCertificateIssueDate).toBe('2025-12-01');

      // Only the late spouse's own fields: no passport data on it.
      const bad = await request(
        'PUT',
        `/api/claims/${claim.id}`,
        { lateSpouse: { ...lateSpouse, passportNumber: 'X1' } },
        auth
      );
      expect(bad.status).toBe(400);

      // Submission names what a survivor claim still needs.
      const validate = await request(
        'GET',
        `/api/claims/${claim.id}/validate`,
        undefined,
        auth
      );
      const v = await validate.json();
      const errors: string[] = v.validation?.errors ?? v.errors ?? [];
      expect(errors).toContain(
        'Please answer whether your late spouse died as a result of an accident'
      );
      expect(errors).toContain('Death certificate is required');
      expect(errors).not.toContain('Move out date is required');
    });

    it('updates claim with address info', async () => {
      const { token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Update claim
      const res = await request(
        'PUT',
        `/api/claims/${createData.claim.id}`,
        claimCurrentAddress,
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.claim.currentAddressLine1).toBe(claimCurrentAddress.currentAddressLine1);
      expect(data.claim.currentCity).toBe(claimCurrentAddress.currentCity);
    });

    it('updates claim with bank details', async () => {
      const { token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Update claim
      const res = await request(
        'PUT',
        `/api/claims/${createData.claim.id}`,
        claimBankDetails,
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.claim.accountHolderName).toBe(claimBankDetails.accountHolderName);
      expect(data.claim.bankName).toBe(claimBankDetails.bankName);
    });

    it('returns 400 for submitted claim', async () => {
      const { token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Manually set status to submitted
      await testDb
        .update(claimsTable)
        .set({ status: 'submitted' })
        .where(eq(claimsTable.id, createData.claim.id));

      // Try to update
      const res = await request(
        'PUT',
        `/api/claims/${createData.claim.id}`,
        { firstName: 'Changed' },
        { Authorization: `Bearer ${token}` }
      );

      expect(res.status).toBe(400);
    });

    it('returns 404 for non-existent claim', async () => {
      const { token } = await createTestUserWithToken();
      const fakeId = crypto.randomUUID();

      const res = await request(
        'PUT',
        `/api/claims/${fakeId}`,
        { firstName: 'Test' },
        { Authorization: `Bearer ${token}` }
      );

      expect(res.status).toBe(404);
    });

    it('saves several employers and refuses too many', async () => {
      const { token } = await createTestUserWithToken();
      const auth = { Authorization: `Bearer ${token}` };
      const created = await request('POST', '/api/claims', {}, auth);
      const { claim } = await created.json();
      createdClaimIds.push(claim.id);
      const put = (employerNames: string[]) =>
        request('PUT', `/api/claims/${claim.id}`, { employerNames }, auth);
      const saved = await put(['Randstad', 'Unknown Firm']);
      expect(saved.status).toBe(200);
      expect((await saved.json()).claim).toMatchObject({
        employerNames: ['Randstad', 'Unknown Firm'],
        employerName: 'Randstad',
      });
      expect((await put(Array(21).fill('A'))).status).toBe(400);
    });

    it("saves the late spouse's employers on a surviving-spouse claim", async () => {
      const { token } = await createTestUserWithToken();
      const auth = { Authorization: `Bearer ${token}` };
      const created = await request('POST', '/api/claims', {}, auth);
      const { claim } = await created.json();
      createdClaimIds.push(claim.id);
      const url = `/api/claims/${claim.id}`;
      const type = { claimType: 'surviving_spouse' };
      expect((await request('PUT', url, type, auth)).status).toBe(200);
      const saved = await request(
        'PUT',
        url,
        {
          lateSpouse: { firstName: 'Test', lastName: 'Person' },
          employerNames: ['Muster GmbH', 'Beispiel AG'],
        },
        auth
      );
      expect(saved.status).toBe(200);
      const read = await request('GET', url, undefined, auth);
      expect((await read.json()).claim).toMatchObject({
        claimType: 'surviving_spouse',
        employerNames: ['Muster GmbH', 'Beispiel AG'],
        lateSpouse: { firstName: 'Test' },
      });
    });

    it('clears the employers when the claim type changes', async () => {
      const { token } = await createTestUserWithToken();
      const auth = { Authorization: `Bearer ${token}` };
      const created = await request(
        'POST',
        '/api/claims',
        { caseType: 'drv_refund' },
        auth
      );
      const { claim } = await created.json();
      createdClaimIds.push(claim.id);
      const put = async (data: object) => {
        const res = await request('PUT', `/api/claims/${claim.id}`, data, auth);
        expect(res.status).toBe(200);
        return (await res.json()).claim;
      };
      const named = {
        employerNames: ['Muster GmbH'],
        employerName: 'Muster GmbH',
      };
      const none = { employerNames: [], employerName: null };
      const types = ['own_refund', 'surviving_spouse', 'own_refund'];
      for (const [i, claimType] of types.entries()) {
        // The answer is what the client form keeps as its own state.
        const changed = await put({ claimType });
        expect(changed).toMatchObject(i ? none : { claimType });
        await put({ employerNames: named.employerNames });
        expect(await put({ claimType })).toMatchObject(named);
      }
    });
  });

  // ============================================================
  // Claim Deletion Tests
  // ============================================================

  describe('DELETE /api/claims/:id', () => {
    it('deletes draft claim', async () => {
      const { token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      // Don't add to cleanup since we're deleting

      // Delete claim
      const res = await request(
        'DELETE',
        `/api/claims/${createData.claim.id}`,
        undefined,
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);

      // Verify deleted
      const getRes = await request(
        'GET',
        `/api/claims/${createData.claim.id}`,
        undefined,
        { Authorization: `Bearer ${token}` }
      );
      expect(getRes.status).toBe(404);
    });

    it('returns 400 for submitted claim', async () => {
      const { token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Set to submitted
      await testDb
        .update(claimsTable)
        .set({ status: 'submitted' })
        .where(eq(claimsTable.id, createData.claim.id));

      // Try to delete
      const res = await request(
        'DELETE',
        `/api/claims/${createData.claim.id}`,
        undefined,
        { Authorization: `Bearer ${token}` }
      );

      expect(res.status).toBe(400);
    });

    it('returns 404 for non-existent claim', async () => {
      const { token } = await createTestUserWithToken();
      const fakeId = crypto.randomUUID();

      const res = await request(
        'DELETE',
        `/api/claims/${fakeId}`,
        undefined,
        { Authorization: `Bearer ${token}` }
      );

      expect(res.status).toBe(404);
    });
  });

  // ============================================================
  // Step Completion Tests
  // ============================================================

  describe('PUT /api/claims/:id/steps/:stepName', () => {
    it('marks step as complete', async () => {
      const { token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Mark step complete
      const res = await request(
        'PUT',
        `/api/claims/${createData.claim.id}/steps/claimType`,
        { completed: true },
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.completedSteps.claimType).toBe(true);
    });

    it('marks step as incomplete', async () => {
      const { token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Mark complete first
      await request(
        'PUT',
        `/api/claims/${createData.claim.id}/steps/claimType`,
        { completed: true },
        { Authorization: `Bearer ${token}` }
      );

      // Mark incomplete
      const res = await request(
        'PUT',
        `/api/claims/${createData.claim.id}/steps/claimType`,
        { completed: false },
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.completedSteps.claimType).toBe(false);
    });

    it('returns 400 for invalid step name', async () => {
      const { token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      const res = await request(
        'PUT',
        `/api/claims/${createData.claim.id}/steps/invalidStep`,
        { completed: true },
        { Authorization: `Bearer ${token}` }
      );

      expect(res.status).toBe(400);
    });
  });

  // ============================================================
  // Document Management Tests
  // ============================================================

  describe('POST /api/claims/:id/documents', () => {
    it('adds document to claim', async () => {
      const { userId, token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Create document
      const docId = await createTestDocument(userId, 'passport');

      // Add document to claim
      const res = await request(
        'POST',
        `/api/claims/${createData.claim.id}/documents`,
        { documentId: docId, documentRole: 'passport' },
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.claimDocument.documentRole).toBe('passport');
    });

    it('returns 400 for invalid document role', async () => {
      const { userId, token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      const docId = await createTestDocument(userId);

      const res = await request(
        'POST',
        `/api/claims/${createData.claim.id}/documents`,
        { documentId: docId, documentRole: 'invalid_role' },
        { Authorization: `Bearer ${token}` }
      );

      expect(res.status).toBe(400);
    });
  });

  describe('GET /api/claims/:id/documents', () => {
    it('returns all documents for claim', async () => {
      const { userId, token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Add documents
      const passportId = await createTestDocument(userId, 'passport');
      await request(
        'POST',
        `/api/claims/${createData.claim.id}/documents`,
        { documentId: passportId, documentRole: 'passport' },
        { Authorization: `Bearer ${token}` }
      );

      // Get documents
      const res = await request(
        'GET',
        `/api/claims/${createData.claim.id}/documents`,
        undefined,
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.documents.length).toBe(1);
      expect(data.documents[0].documentRole).toBe('passport');
    });
  });

  describe('DELETE /api/claims/:id/documents/:documentId', () => {
    it('removes document from claim', async () => {
      const { userId, token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Add document
      const docId = await createTestDocument(userId, 'passport');
      await request(
        'POST',
        `/api/claims/${createData.claim.id}/documents`,
        { documentId: docId, documentRole: 'passport' },
        { Authorization: `Bearer ${token}` }
      );

      // Remove document
      const res = await request(
        'DELETE',
        `/api/claims/${createData.claim.id}/documents/${docId}`,
        undefined,
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
    });
  });

  // ============================================================
  // Validation Tests
  // ============================================================

  describe('GET /api/claims/:id/validate', () => {
    it('returns validation result for incomplete claim', async () => {
      const { token } = await createTestUserWithToken();

      // Create a DRV refund claim (the step checks belong to that flow)
      const createRes = await request('POST', '/api/claims', { caseType: 'drv_refund' }, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Validate
      const res = await request(
        'GET',
        `/api/claims/${createData.claim.id}/validate`,
        undefined,
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.validation.isValid).toBe(false);
      expect(data.validation.missingSteps.length).toBeGreaterThan(0);
      expect(data.validation.errors.length).toBeGreaterThan(0);
    });
  });

  // ============================================================
  // Submission Tests
  // ============================================================

  describe('POST /api/claims/:id/submit', () => {
    it('returns 400 for incomplete claim', async () => {
      const { token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Try to submit
      const res = await request(
        'POST',
        `/api/claims/${createData.claim.id}/submit`,
        undefined,
        { Authorization: `Bearer ${token}` }
      );

      expect(res.status).toBe(400);
    });

    it('returns error for non-existent claim', async () => {
      const { token } = await createTestUserWithToken();
      const fakeId = crypto.randomUUID();

      const res = await request(
        'POST',
        `/api/claims/${fakeId}/submit`,
        undefined,
        { Authorization: `Bearer ${token}` }
      );

      // API returns 500 for not found claims in submit (generic error handling)
      expect([404, 500]).toContain(res.status);
      const data = await res.json() as any;
      expect(data.success).toBe(false);
    });

    it('rejects a malformed terms version before submitting', async () => {
      const { token } = await createTestUserWithToken();
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = (await createRes.json()) as any;
      createdClaimIds.push(createData.claim.id);

      for (const body of [{ termsVersion: '' }, { termsVersion: 'a b' }, { other: 1 }]) {
        const res = await request(
          'POST',
          `/api/claims/${createData.claim.id}/submit`,
          body,
          { Authorization: `Bearer ${token}` }
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as any).error).toBe('Invalid terms version');
      }
    });

    it('accepts a terms version on an incomplete claim and still validates', async () => {
      const { token } = await createTestUserWithToken();
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = (await createRes.json()) as any;
      createdClaimIds.push(createData.claim.id);

      const res = await request(
        'POST',
        `/api/claims/${createData.claim.id}/submit`,
        { termsVersion: '2026-12-17' },
        { Authorization: `Bearer ${token}` }
      );

      // Validation, not the body, rejects it; nothing is recorded.
      expect(res.status).toBe(400);
      expect(((await res.json()) as any).error).toMatch(/validation failed/);
      const [row] = await testDb
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, createData.claim.id));
      expect(row.termsVersion).toBeNull();
    });
  });

  // ============================================================
  // Signature Tests
  // ============================================================

  describe('POST /api/claims/:id/signature', () => {
    it('attaches signature to claim', async () => {
      const { userId, token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json();
      createdClaimIds.push(createData.claim.id);

      // Create signature
      const sigId = await createTestSignature(userId);

      // Attach signature
      const res = await request(
        'POST',
        `/api/claims/${createData.claim.id}/signature`,
        { signatureId: sigId },
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.claim.signatureId).toBe(sigId);
      expect(data.claim.signatureCompletedAt).toBeDefined();
    });
  });

  // ============================================================
  // Workflow Tests
  // ============================================================

  describe('POST /api/claims/:id/workflow', () => {
    it('transitions workflow state', async () => {
      const { token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json() as any;
      createdClaimIds.push(createData.claim.id);

      // Transition state (API uses POST for workflow transitions)
      const res = await request(
        'POST',
        `/api/claims/${createData.claim.id}/workflow`,
        { state: 'documents' },
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json() as any;

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.claim.workflowState).toBe('documents');
    });

    it('returns 400 for invalid workflow state', async () => {
      const { token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json() as any;
      createdClaimIds.push(createData.claim.id);

      // Invalid state gets rejected by zod validator with 400
      const res = await request(
        'POST',
        `/api/claims/${createData.claim.id}/workflow`,
        { state: 'invalid_state' },
        { Authorization: `Bearer ${token}` }
      );

      expect(res.status).toBe(400);
    });
  });

  describe('GET /api/claims/:id/workflow/history', () => {
    it('returns workflow history', async () => {
      const { token } = await createTestUserWithToken();

      // Create claim
      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json() as any;
      createdClaimIds.push(createData.claim.id);

      // Make a transition (API uses POST for workflow transitions)
      await request(
        'POST',
        `/api/claims/${createData.claim.id}/workflow`,
        { state: 'documents' },
        { Authorization: `Bearer ${token}` }
      );

      // Get history
      const res = await request(
        'GET',
        `/api/claims/${createData.claim.id}/workflow/history`,
        undefined,
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json() as any;

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(Array.isArray(data.history)).toBe(true);
      // History includes at least the transition we made
      expect(data.history.length).toBeGreaterThanOrEqual(1);
    });

    it('shows the owner no internal notes, names or ids', async () => {
      const { token } = await createTestUserWithToken();
      const auth = { Authorization: `Bearer ${token}` };
      const created = (await (
        await request('POST', '/api/claims', {}, auth)
      ).json()) as any;
      const claimId = created.claim.id;
      createdClaimIds.push(claimId);
      await testDb.insert(claimWorkflowStates).values({
        claimId,
        state: 'submitted',
        triggeredBy: 'admin',
        metadata: {
          type: 'posting_date_corrected',
          reason: 'internal reason',
          note: 'internal note',
          adminUserId: 'internal id',
          adminEmail: 'internal@example.com',
          firmId: 'internal firm',
          fileName: 'internal.pdf',
        },
      });
      const res = await request(
        'GET',
        `/api/claims/${claimId}/workflow/history`,
        undefined,
        auth
      );
      const text = await res.text();
      expect(text).not.toContain('internal');
      const { history } = JSON.parse(text);
      expect(history.length).toBeGreaterThanOrEqual(2);
      for (const entry of history) {
        expect(Object.keys(entry).sort()).toEqual([
          'claimId',
          'createdAt',
          'id',
          'previousState',
          'state',
        ]);
      }
    });
  });

  // ============================================================
  // Claim PDF Generation/Download Tests
  // ============================================================

  describe('GET /api/claims/:id/pdf', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('returns 404 when PDF has not been generated yet', async () => {
      const { token } = await createTestUserWithToken();

      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json() as any;
      createdClaimIds.push(createData.claim.id);

      const res = await request(
        'GET',
        `/api/claims/${createData.claim.id}/pdf`,
        undefined,
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json() as any;

      expect(res.status).toBe(404);
      expect(data.success).toBe(false);
      expect(data.error).toBe('PDF not generated yet');
    });
  });

  describe('POST /api/claims/:id/generate-pdf', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('generates and returns a download URL for the PDF', async () => {
      const { token } = await createTestUserWithToken();

      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json() as any;
      createdClaimIds.push(createData.claim.id);

      const generateSpy = vi
        .spyOn(ClaimPdfService, 'generateAndStoreForClaim')
        .mockResolvedValue({
          pdfS3Key: `claims/${createData.claim.id}/vbl-claim-package-123.pdf`,
          bytes: new Uint8Array([1, 2, 3]),
        });
      const presignedSpy = vi
        .spyOn(s3Utils, 'getPresignedUrl')
        .mockResolvedValue('https://example.com/signed-url');

      const res = await request(
        'POST',
        `/api/claims/${createData.claim.id}/generate-pdf`,
        undefined,
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json() as any;

      expect(res.status).toBe(200);
      expect(data.success).toBe(true);
      expect(data.data.pdfS3Key).toBe(
        `claims/${createData.claim.id}/vbl-claim-package-123.pdf`
      );
      expect(data.data.downloadUrl).toBe('https://example.com/signed-url');
      expect(generateSpy).toHaveBeenCalledWith(
        createData.claim.id,
        expect.any(String)
      );
      expect(presignedSpy).toHaveBeenCalledWith(
        `claims/${createData.claim.id}/vbl-claim-package-123.pdf`
      );
    });

    it('returns 404 when generating PDF for another user\'s claim', async () => {
      const { token: token1 } = await createTestUserWithToken();
      const { token: token2 } = await createTestUserWithToken();

      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token1}`,
      });
      const createData = await createRes.json() as any;
      createdClaimIds.push(createData.claim.id);

      vi.spyOn(ClaimPdfService, 'generateAndStoreForClaim').mockRejectedValue(
        new Error('Claim not found')
      );

      const res = await request(
        'POST',
        `/api/claims/${createData.claim.id}/generate-pdf`,
        undefined,
        { Authorization: `Bearer ${token2}` }
      );

      const data = await res.json() as any;

      expect(res.status).toBe(404);
      expect(data.success).toBe(false);
    });

    it('returns 400 when required fields are missing', async () => {
      const { token } = await createTestUserWithToken();

      const createRes = await request('POST', '/api/claims', {}, {
        Authorization: `Bearer ${token}`,
      });
      const createData = await createRes.json() as any;
      createdClaimIds.push(createData.claim.id);

      vi.spyOn(ClaimPdfService, 'generateAndStoreForClaim').mockRejectedValue(
        new Error('Cannot generate PDF, missing: firstName, lastName')
      );

      const res = await request(
        'POST',
        `/api/claims/${createData.claim.id}/generate-pdf`,
        undefined,
        { Authorization: `Bearer ${token}` }
      );

      const data = await res.json() as any;

      expect(res.status).toBe(400);
      expect(data.success).toBe(false);
      expect(data.details).toContain('missing');
    });
  });
});

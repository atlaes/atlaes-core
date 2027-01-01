/**
 * Service events (migration 0092) and the employers of a claim (0091)
 * against PostgreSQL, through the claim start, save, submit and completion.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { PgDatabase } from 'drizzle-orm/pg-core';
import { db } from '../utils/db';
import { logger } from '../utils/logger';
import { claimsTable } from '../drizzle/schema/claims';
import { serviceEvents } from '../drizzle/schema/service-events';
import { auditLogs, users } from '../drizzle/schema/shared';
import { ClaimsApplicationService } from './claims-application';
import { ClaimReviewService } from './claim-review';
import {
  claimStartRoute,
  recordClaimEvent,
  recordServiceEvent,
  type ServiceEventInput,
} from './service-events';

const tag = Math.random().toString(36).slice(2, 8);
const userIds: string[] = [];

async function newUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({
      email: `events-${tag}-${userIds.length}@example.com`,
      emailVerified: true,
      authProvider: 'magic_link',
    })
    .returning();
  userIds.push(u.id);
  return u.id;
}

const allEventsOf = (userId: string): Promise<any[]> =>
  db
    .select()
    .from(serviceEvents)
    .where(eq(serviceEvents.userId, userId))
    .orderBy(asc(serviceEvents.createdAt));
/** Opportunities apart: an order writes one in the same moment. */
const eventsOf = async (userId: string) =>
  (await allEventsOf(userId)).filter((e) => e.event !== 'service_opportunity');
const opportunitiesOf = async (userId: string) =>
  (await allEventsOf(userId)).filter((e) => e.event === 'service_opportunity');

// A GPR claim is only ordered with the Service Terms (services/orders.ts).
const TERMS = { version: 'test', ip: null };
const service = ClaimsApplicationService as any;
function stubSubmission() {
  vi.spyOn(service, 'validateForSubmission').mockResolvedValue({
    isValid: true,
    errors: [],
    warnings: [],
  });
  vi.spyOn(service, 'applyProviderAddress').mockResolvedValue(undefined);
  vi.spyOn(service, 'dispatchSubmittedClaim').mockResolvedValue(undefined);
  vi.spyOn(ClaimReviewService as any, 'startReview').mockResolvedValue(
    undefined
  );
}

afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  if (!userIds.length) return;
  await db.delete(serviceEvents).where(inArray(serviceEvents.userId, userIds));
  await db.delete(claimsTable).where(inArray(claimsTable.userId, userIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('recordServiceEvent', () => {
  const offered = (userId: string): ServiceEventInput => ({
    event: 'service_offered',
    key: `income_tax:${userId}`,
    userId,
    service: 'income_tax',
    originService: 'gpr',
    route: 'account',
    source: 'account_card',
  });

  it('keeps the first of its kind and ignores repeats', async () => {
    const userId = await newUser();
    const occurredAt = new Date('2027-01-05T10:00:00Z');
    expect(await recordServiceEvent({ ...offered(userId), occurredAt })).toBe(
      'recorded'
    );
    expect(
      await Promise.all([
        recordServiceEvent(offered(userId)),
        recordServiceEvent(offered(userId)),
      ])
    ).toEqual(['duplicate', 'duplicate']);
    const rows = await eventsOf(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0].occurredAt).toEqual(occurredAt);
  });

  it('refuses personal data, free text and wrong amounts', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined as any);
    const userId = await newUser();
    const fee = { event: 'service_fee_recorded', currency: 'EUR' };
    const bad: object[] = [
      { key: 'someone@example.com' },
      { reference: 'Mei Tanaka' },
      { result: 'Pension found at SAP' },
      { email: 'someone@example.com' },
      { event: 'something_else' },
      { service: null },
      { amountCents: 100, currency: 'EUR' },
      { ...fee },
      { ...fee, amountCents: 1.5 },
    ];
    for (const over of bad)
      expect(
        await recordServiceEvent({
          ...offered(userId),
          ...over,
        } as ServiceEventInput)
      ).toBe('failed');
    expect(await eventsOf(userId)).toEqual([]);
  });

  it('stores fees and rewards with currency and reference', async () => {
    const userId = await newUser();
    const reward = { amountCents: 5000, currency: 'EUR', reference: 'R-1' };
    expect(
      await recordServiceEvent({
        event: 'referral_reward_owed',
        key: `referral:${userId}`,
        userId,
        source: 'referral_check',
        ...reward,
      })
    ).toBe('recorded');
    expect(await eventsOf(userId)).toMatchObject([
      { ...reward, service: null },
    ]);
  });

  it('a failed event leaves the surrounding work intact', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined as any);
    const userId = await newUser();
    await db.transaction(async (tx: any) => {
      const claimId = '00000000-0000-4000-8000-000000000000';
      expect(
        await recordServiceEvent({ ...offered(userId), claimId }, tx)
      ).toBe('failed');
      await tx.execute(sql`select 1`);
      expect(await recordServiceEvent(offered(userId), tx)).toBe('recorded');
    });
    expect(await eventsOf(userId)).toHaveLength(1);
  });

  it('goes with the work when that is rolled back', async () => {
    const userId = await newUser();
    await db
      .transaction(async (tx: any) => {
        await recordServiceEvent(offered(userId), tx);
        throw new Error('undo');
      })
      .catch(() => undefined);
    expect(await eventsOf(userId)).toEqual([]);
  });
});

describe('route of a claim start', () => {
  const now = new Date('2027-01-05T10:00:00Z');
  const visits = (...touches: object[]) => ({ touches });
  const mail = { at: '2027-01-05T08:00:00Z', utmMedium: 'Email' };

  it('takes what the app says, and unknown without a sign', () => {
    expect(claimStartRoute('email', null, now)).toBe('email');
    expect(claimStartRoute('account', null, now)).toBe('account');
    expect(claimStartRoute(null, null, now)).toBe('unknown');
    expect(claimStartRoute(null, visits({ at: 'x' }), now)).toBe('unknown');
  });

  it('an e-mail link counts when it was the last visit, within a day', () => {
    expect(claimStartRoute('account', visits(mail), now)).toBe('email');
    const ad = { at: '2027-01-05T09:00:00Z', utmMedium: 'cpc' };
    expect(claimStartRoute('account', visits(mail, ad), now)).toBe('account');
    const old = { ...mail, at: '2027-01-03T08:00:00Z' };
    expect(claimStartRoute(null, visits(old), now)).toBe('unknown');
  });
});

describe('events of a claim', () => {
  it('start, order and completion, once each', async () => {
    stubSubmission();
    const userId = await newUser();
    const claim = await service.createClaim(userId, undefined, 'drv_refund');
    await service.submitClaim(claim.id, userId, TERMS);
    // A second click gives back the same order and records nothing.
    const again = await service.submitClaim(claim.id, userId, TERMS);
    expect(again.id).toBe(claim.id);
    await service.updateClaimStatus(claim.id, 'processing', userId);
    await service.updateClaimStatus(claim.id, 'completed', userId);
    const rows = await eventsOf(userId);
    expect(rows.map((r) => [r.event, r.route, r.actorId])).toEqual([
      ['service_requested', 'unknown', null],
      ['service_agreed', 'unknown', null],
      ['service_completed', 'staff', userId],
    ]);
    for (const r of rows)
      expect(r).toMatchObject({
        service: 'gpr',
        claimId: claim.id,
        originService: null,
      });
  });

  it.each(['account', 'email'] as const)(
    'started from the %s: the order keeps that route',
    async (entry) => {
      stubSubmission();
      const userId = await newUser();
      const claim = await service.createClaim(
        userId,
        undefined,
        'drv_refund',
        null,
        {},
        null,
        entry
      );
      await service.submitClaim(claim.id, userId, TERMS);
      expect((await eventsOf(userId)).map((r) => [r.event, r.route])).toEqual([
        ['service_requested', entry],
        ['service_agreed', entry],
      ]);
    }
  );

  it('a start by a staff member is staff, whatever else is given', async () => {
    const userId = await newUser();
    const actorId = await newUser();
    const id = '00000000-0000-4000-8000-000000000001';
    await db.insert(claimsTable).values({ id, userId, caseType: 'drv_refund' });
    await recordClaimEvent(
      'service_requested',
      { id, userId, caseType: 'drv_refund' },
      { route: 'account', source: 'admin', actorId }
    );
    expect(await eventsOf(userId)).toMatchObject([{ route: 'staff', actorId }]);
  });

  it('an order of a draft from before the events has an unknown route', async () => {
    stubSubmission();
    const userId = await newUser();
    const claim = await service.createClaim(userId, undefined, 'drv_refund');
    await db.delete(serviceEvents).where(eq(serviceEvents.userId, userId));
    await service.submitClaim(claim.id, userId, TERMS);
    expect(await eventsOf(userId)).toMatchObject([
      { event: 'service_agreed', route: 'unknown' },
    ]);
  });

  it('names the claim a second service came from, but not a draft', async () => {
    stubSubmission();
    const userId = await newUser();
    const start = (caseType: string) =>
      service.createClaim(userId, undefined, caseType);
    const gpr = await start('drv_refund');
    const early = await start('vbl_refund');
    await service.submitClaim(gpr.id, userId, TERMS);
    const second = await start('vbl_refund');
    const rows = await eventsOf(userId);
    const of = (id: string) => rows.find((r) => r.claimId === id);
    expect(of(early.id)).toMatchObject({
      service: 'company_pension',
      originClaimId: null,
    });
    expect(of(second.id)).toMatchObject({
      service: 'company_pension',
      originService: 'gpr',
      originClaimId: gpr.id,
    });
  });

  it('stays when the draft is deleted, without the claim', async () => {
    const userId = await newUser();
    const claim = await service.createClaim(userId, undefined, 'drv_refund');
    await service.deleteClaim(claim.id, userId);
    expect(await eventsOf(userId)).toMatchObject([
      { event: 'service_requested', claimId: null },
    ]);
  });
});

describe('the opportunity of another pension', () => {
  const draft = (userId: string, caseType = 'drv_refund') =>
    service.createClaim(userId, undefined, caseType);

  it('is written with the order of a refund, once, offered or not', async () => {
    stubSubmission();
    const userId = await newUser();
    const claim = await draft(userId);
    expect(await opportunitiesOf(userId)).toEqual([]);
    await service.submitClaim(claim.id, userId, TERMS);
    await service.submitClaim(claim.id, userId, TERMS);
    const rows = await opportunitiesOf(userId);
    expect(rows).toHaveLength(1);
    const [order] = await db
      .select({ at: claimsTable.submittedAt })
      .from(claimsTable)
      .where(eq(claimsTable.id, claim.id));
    expect(rows[0]).toMatchObject({
      service: 'company_pension',
      claimId: null,
      originService: 'gpr',
      originClaimId: claim.id,
      occurredAt: order.at,
      // The key of the offer.
      dedupeKey: `service_opportunity:other_refunds:${claim.id}`,
    });
  });

  it('is not one for the claim of a late spouse or of another service', async () => {
    stubSubmission();
    const userId = await newUser();
    const spouse = await draft(userId);
    await db
      .update(claimsTable)
      .set({ claimType: 'surviving_spouse' })
      .where(eq(claimsTable.id, spouse.id));
    await service.submitClaim(spouse.id, userId, TERMS);
    const other = await newUser();
    const pension = await draft(other, 'vbl_refund');
    await service.submitClaim(pension.id, other, TERMS);
    for (const id of [userId, other]) {
      expect((await eventsOf(id)).map((e) => e.event)).toContain(
        'service_agreed'
      );
      expect(await opportunitiesOf(id)).toEqual([]);
    }
  });

  it('is not one for a client whose company pension we already handle', async () => {
    stubSubmission();
    const userId = await newUser();
    const pension = await draft(userId, 'vbl_refund');
    const first = await draft(userId);
    await service.submitClaim(first.id, userId, TERMS);
    // A draft alone is no order yet.
    expect(await opportunitiesOf(userId)).toHaveLength(1);
    await db
      .update(claimsTable)
      .set({ status: 'submitted' })
      .where(eq(claimsTable.id, pension.id));
    const second = await draft(userId);
    await service.submitClaim(second.id, userId, TERMS);
    expect((await opportunitiesOf(userId)).map((r) => r.originClaimId)).toEqual(
      [first.id]
    );
  });

  it('never stops the order: a failing lookup leaves only the event out', async () => {
    stubSubmission();
    const userId = await newUser();
    const claim = await draft(userId);
    const select = PgDatabase.prototype.select;
    let failed = 0;
    // A real error of the database, which ends its transaction.
    const spy = vi
      .spyOn(PgDatabase.prototype, 'select')
      .mockImplementation(function (this: any, fields?: any) {
        const lookup =
          Object.keys(fields ?? {}).join() ===
          'caseType,pensionType,applicationId';
        if (lookup) failed += 1;
        return (select as any).call(
          this,
          lookup ? { ...fields, caseType: sql`1 / 0` } : fields
        );
      } as any);
    try {
      await service.submitClaim(claim.id, userId, TERMS);
    } finally {
      spy.mockRestore();
    }
    expect(failed).toBe(1);
    const [order] = await db
      .select({ status: claimsTable.status, at: claimsTable.submittedAt })
      .from(claimsTable)
      .where(eq(claimsTable.id, claim.id));
    expect(order.status).not.toBe('draft');
    expect(order.at).not.toBeNull();
    expect((await eventsOf(userId)).map((e) => e.event)).toContain(
      'service_agreed'
    );
    expect(await opportunitiesOf(userId)).toEqual([]);
  });
});

describe('employers of a claim', () => {
  it('saves several, shows them again and clears them', async () => {
    const userId = await newUser();
    const claim = await service.createClaim(userId, undefined, 'drv_refund');
    expect(claim.employerNames).toEqual([]);
    const save = (data: object) => service.updateClaim(claim.id, userId, data);
    expect(
      await save({ employerNames: ['Randstad', ' Unknown Firm ', 'randstad'] })
    ).toMatchObject({
      employerNames: ['Randstad', 'Unknown Firm'],
      employerName: 'Randstad',
    });
    // An app version from before this field.
    expect(await save({ employerName: 'Adecco' })).toMatchObject({
      employerNames: ['Adecco', 'Unknown Firm'],
      employerName: 'Adecco',
    });
    expect(await save({ employerNames: [] })).toMatchObject({
      employerNames: [],
      employerName: null,
    });
  });

  it('shows the single employer of an older claim', async () => {
    const userId = await newUser();
    const claim = await service.createClaim(userId, undefined, 'drv_refund');
    await db
      .update(claimsTable)
      .set({ employerName: 'SAP SE' })
      .where(eq(claimsTable.id, claim.id));
    expect((await service.getClaim(claim.id, userId)).employerNames).toEqual([
      'SAP SE',
    ]);
  });
});

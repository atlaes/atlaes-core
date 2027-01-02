import { eq, inArray } from 'drizzle-orm';
import { afterAll, expect, it } from 'vitest';
import { claimsTable } from '../drizzle/schema/claims';
import { leads } from '../drizzle/schema/leads';
import { refundIntroductions } from '../drizzle/schema/partners';
import { auditLogs, users } from '../drizzle/schema/shared';
import { requestsAs } from '../test/gpr-order';
import claims from '../routes/claims';
import { db } from '../utils/db';
import { createLead } from './leads';
import { inheritPartnerFromLeads } from './partners';

/**
 * Lead sources (launch task 188) must not change who is paid. This file uses
 * nothing of theirs on purpose, so that it runs on the code before them too.
 */
const stamp = Date.now();
const email = `test-laterad-${stamp}@example.com`;
let userId = '';

afterAll(async () => {
  await db.delete(claimsTable).where(eq(claimsTable.userId, userId));
  await db.delete(leads).where(eq(leads.email, email));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, [userId]));
  await db.delete(users).where(eq(users.id, userId));
});

it('a partner introduction stays when an ad brings the visitor back', async () => {
  const partnerVisit = {
    at: '2026-12-01T10:00:00.000Z',
    landingPage: '/check/3-step',
    entryPath: '/Simple_Germany',
    utmSource: 'simplegermany',
  };
  const adVisit = {
    at: '2026-12-20T10:00:00.000Z',
    landingPage: '/pricing',
    utmSource: 'google',
    utmMedium: 'cpc',
    gclid: 'G1',
  };
  const start = {
    at: '2026-12-20T10:01:00.000Z',
    kind: 'button',
    placement: '/pricing#fees',
    lastContentPage: '/pricing',
  };
  const lead = await createLead({
    type: 'claim-lead',
    email,
    placement: 'contact',
    ...partnerVisit,
    touches: [partnerVisit, adVisit],
    claimStart: start,
  } as never);
  const credit = { partner: 'simplegermany', placement: 'simplegermany-cpc' };
  expect(lead).toMatchObject(credit);

  const [u] = await db
    .insert(users)
    .values({ email, emailVerified: true, authProvider: 'magic_link' })
    .returning();
  userId = u.id;
  await inheritPartnerFromLeads(userId, email);
  const call = requestsAs('/api/claims', claims, { id: userId, email });
  // This browser only knows the ad.
  const res = await call('', {
    caseType: 'drv_refund',
    attribution: {
      ...adVisit,
      capturedAt: adVisit.at,
      touches: [adVisit],
      claimStart: start,
    },
  });
  expect(res.status).toBe(200);

  const [account] = await db.select().from(users).where(eq(users.id, userId));
  expect(account).toMatchObject(credit);
  expect(account.attribution).toMatchObject({
    touches: [partnerVisit, adVisit],
    resolution: { ...credit, matchedBy: 'entry_path', touchIndex: 0 },
  });
  const [claim] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.userId, userId));
  expect(claim).toMatchObject(credit);
  const [intro] = await db
    .select()
    .from(refundIntroductions)
    .where(eq(refundIntroductions.claimId, claim.id));
  expect(intro).toMatchObject(credit);
});

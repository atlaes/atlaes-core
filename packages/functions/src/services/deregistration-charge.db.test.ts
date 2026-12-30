/**
 * A paid deregistration without its EUR 50 (launch task 87), against
 * PostgreSQL. The storage and the OCR are stubbed; made-up data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

vi.mock('./abmeldung-ocr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./abmeldung-ocr')>()),
  extractAbmeldungData: vi.fn(async () => ({ success: false })),
}));

import * as s3 from '../utils/s3';
import { db } from '../utils/db';
import { claimsTable } from '../drizzle/schema/claims';
import { payoutReleases } from '../drizzle/schema/payout';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { letterWorld } from '../test/letters';
import {
  deregistrationCharge,
  deregistrationChargeOf,
  type DeregistrationFacts,
} from './deregistration-charge';
import { chargeNotice } from '../../../../apps/admin/lib/deregistration-charge-rules';

vi.mock('./deregistration-charge', { spy: true });

vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined as never);
vi.spyOn(s3, 'getPresignedUrl').mockResolvedValue('https://s3.example/file');

const w = letterWorld();
beforeAll(() => w.start());
afterAll(async () => {
  await w.stop();
  vi.restoreAllMocks();
});

const chargeOf = async (id: string) =>
  (
    await w.call(
      'case_manager',
      'GET',
      `/admin/claims/${id}/deregistration-charge`
    )
  ).body.charge;

async function attach(id: string, paidService?: boolean) {
  const form = new FormData();
  form.append('file', w.pdf(null));
  if (paidService !== undefined)
    form.append('paidService', String(paidService));
  return w.call('case_manager', 'POST', `/admin/claims/${id}/abmeldung`, form);
}

const release = (claimId: string, surcharge: string) =>
  db.insert(payoutReleases).values({
    claimId,
    amountReceivedEur: '1000.00',
    valueDate: '2026-12-01',
    feeEur: '97.50',
    lawFirmFeeEur: '50.00',
    atlaesShareEur: '47.50',
    clientAmountEur: '902.50',
    deregistrationSurchargeEur: surcharge,
  });

describe('is the charge missing?', () => {
  const facts = (over: Partial<DeregistrationFacts>): DeregistrationFacts => ({
    ordered: false,
    done: false,
    charged: false,
    appliedEur: null,
    ...over,
  });
  it.each([
    [{}, 'ok'],
    [{ charged: true }, 'ok'],
    [{ ordered: true }, 'ordered_not_charged'],
    [{ done: true }, 'done_not_charged'],
    [{ ordered: true, done: true, charged: true }, 'ok'],
    [{ done: true, appliedEur: 50 }, 'ok'],
    [{ done: true, appliedEur: 0 }, 'absorbed'],
    // Switched on, but the payout was fixed without it.
    [{ ordered: true, charged: true, appliedEur: 0 }, 'absorbed'],
  ] as const)('%j: %s', (over, expected) => {
    expect(deregistrationCharge(facts(over))).toBe(expected);
  });

  it('asks for the surcharge before the lock and for nothing after it', () => {
    expect(chargeNotice('ok')).toBeNull();
    expect(chargeNotice('done_not_charged')).toMatchObject({ tone: 'warn' });
    expect(chargeNotice('absorbed')).toMatchObject({ tone: 'info' });
    expect(chargeNotice('absorbed')!.text).toMatch(/Nothing to do/);
  });
});

describe('on the claim', () => {
  it('warns when the paid certificate is attached, until it is charged', async () => {
    const c = await w.newCase({ deregistrationServiceRequested: true });
    expect(await chargeOf(c.id)).toBe('ordered_not_charged');
    const done = await attach(c.id, true);
    expect(done.status).toBe(201);
    expect(done.body.charge).toBe('done_not_charged');
    const set = await w.call(
      'case_manager',
      'PUT',
      `/admin/payout/claims/${c.id}/deregistration-surcharge`,
      { enabled: true, reason: 'Agreed in writing' }
    );
    expect(set.status).toBe(200);
    expect(await chargeOf(c.id)).toBe('ok');
  });

  it('says nothing about a certificate the client sent', async () => {
    const c = await w.newCase();
    expect((await attach(c.id)).body.charge).toBe('ok');
    expect(await chargeOf(c.id)).toBe('ok');
  });

  it('a certificate that is saved is no failed upload', async () => {
    const c = await w.newCase();
    vi.mocked(deregistrationChargeOf).mockRejectedValueOnce(
      new Error('Database away')
    );
    const r = await attach(c.id, true);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ success: true, charge: null });
  });

  it('after the lock: absorbed, and nothing about the payout changes', async () => {
    const c = await w.newCase();
    await release(c.id, '0');
    const before = await w.one(
      payoutReleases,
      eq(payoutReleases.claimId, c.id)
    );
    const done = await attach(c.id, true);
    expect(done.body.charge).toBe('absorbed');
    expect(
      await w.one(payoutReleases, eq(payoutReleases.claimId, c.id))
    ).toEqual(before);
    const claim = await w.one(claimsTable, eq(claimsTable.id, c.id));
    expect(claim.deregistrationSurcharge).toBe(false);
    const tasks = await db
      .select()
      .from(staffTasks)
      .where(eq(staffTasks.claimId, c.id));
    expect(tasks).toHaveLength(0);
  });

  it('is not about other services, nor for callers', async () => {
    const c = await w.newCase({
      caseType: 'bav_cashout',
      deregistrationServiceRequested: true,
    });
    expect(await chargeOf(c.id)).toBe('ok');
    const r = await w.call(
      'caller',
      'GET',
      `/admin/claims/${c.id}/deregistration-charge`
    );
    expect(r.status).toBe(403);
  });
});

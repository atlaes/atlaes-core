/**
 * Outstanding refund documents against PostgreSQL (spec v1.5, part C):
 * one staff task per missing item, escalated once, closed by the match;
 * nothing reaches the client.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import * as notices from '../client-updates/emails/send';
import { PayoutEmailService } from '../payout-emails';
import { FollowUpsService } from '../follow-ups';
import { PayoutFlowService } from '.';
import { RefundDocumentsService } from './refund-documents';

const tag = Math.random().toString(36).slice(2, 8);
const ref = `T-${tag}`;
let userId = '';
let adminId = '';
let claimId = '';
const mails: { subject: string }[] = [];

const on = (day: string) => new Date(`${day}T06:00:00Z`);
const tasks = () =>
  db.select().from(payoutTasks).where(eq(payoutTasks.claimId, claimId));
const mine = async (day: string) =>
  (await RefundDocumentsService.list(on(day))).items.filter(
    (i) => i.claimId === claimId
  );
const subjects = () => mails.splice(0).map((m) => m.subject);

beforeAll(async () => {
  vi.spyOn(notices, 'sendTaskNoticeEmail').mockImplementation(async (m) => {
    mails.push(m);
    return true;
  });
  const [u, a] = await db
    .insert(users)
    .values([
      { email: `refdoc-client-${tag}@example.com`, emailVerified: true },
      {
        email: `refdoc-admin-${tag}@example.com`,
        emailVerified: true,
        role: 'admin',
      },
    ])
    .returning();
  userId = u.id;
  adminId = a.id;
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId,
      caseType: 'drv_refund',
      status: 'submitted',
      firstName: 'Priya',
      lastName: 'Specimen',
      lawFirmRef: ref,
    })
    .returning();
  claimId = c.id;
  await PayoutFlowService.onFundsRecorded(claimId, {
    amountEur: 4250,
    valueDate: '2026-11-02',
  });
  subjects();
  await db.delete(payoutTasks).where(eq(payoutTasks.claimId, claimId));
});

afterAll(async () => {
  vi.restoreAllMocks();
  if (claimId) await db.delete(claimsTable).where(eq(claimsTable.id, claimId));
});

describe('outstanding refund documents (db)', () => {
  it('day 7: listed as waiting, no task', async () => {
    await PayoutEmailService.run(claimId, on('2026-11-11'));
    expect(await tasks()).toEqual([]);
    expect(await mine('2026-11-11')).toMatchObject([
      { workingDay: 7, phase: 'waiting', reference: ref, dueToday: false },
    ]);
  });

  it('day 8: one task and one notice, however often it runs', async () => {
    for (const d of ['2026-11-12', '2026-11-12', '2026-11-13'])
      await PayoutEmailService.run(claimId, on(d));
    const rows = await tasks();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'missing_decision',
      status: 'open',
      urgent: false,
      escalatedAt: null,
    });
    expect(subjects()).toEqual([`Missing Bescheid · ${ref}`]);
    expect(await RefundDocumentsService.closesItself(rows[0].id)).toBe(true);
  });

  it('a follow-up is recorded without resolving anything', async () => {
    const [item] = await mine('2026-11-13');
    expect(item.dueToday).toBe(true);
    const save = (o: object) =>
      RefundDocumentsService.record(
        claimId,
        { key: item.key, ...o },
        { id: adminId },
        on('2026-11-13')
      );
    await expect(save({ action: 'Asked the DRV contact' })).rejects.toThrow(
      /next follow-up/
    );
    await expect(
      save({ action: 'Asked', nextFollowUpOn: '2026-11-13' })
    ).rejects.toThrow(/after today/);
    await save({
      action: 'Asked the DRV contact for a copy',
      nextFollowUpOn: '2026-11-16',
    });
    await save({ owner: 'Trixie' });
    const [after] = await mine('2026-11-13');
    expect(after).toMatchObject({
      phase: 'due',
      owner: 'Trixie',
      nextFollowUpOn: '2026-11-16',
      dueToday: false,
    });
    expect(after.history).toHaveLength(2);
    expect((await mine('2026-11-16'))[0].dueToday).toBe(true);
  });

  it('day 12: the same task is escalated once', async () => {
    for (const d of ['2026-11-18', '2026-11-19'])
      await PayoutEmailService.run(claimId, on(d));
    const rows = await tasks();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'open', urgent: true });
    expect(rows[0].escalatedAt).not.toBeNull();
    expect(subjects()).toEqual([`Escalated: Missing Bescheid · ${ref}`]);
  });

  it('replaces the value-date chase on the follow-up list', async () => {
    const { items } = await FollowUpsService.list('office', 'all');
    expect(items.filter((i) => i.claimId === claimId)).toEqual([]);
  });

  it('a decision with another amount turns it into a reconciliation, the match closes all', async () => {
    const d = await PayoutFlowService.recordDecision(
      claimId,
      {
        file: new File([Buffer.from('%PDF-1.4\n%%EOF')], 'b.pdf', {
          type: 'application/pdf',
        }),
        receivedAt: '2026-11-19',
        refundAmountEur: 4300,
        runExtraction: false,
        confirmRefundDecision: true,
      },
      { id: adminId }
    );
    let open = (await tasks()).filter(
      (t) => t.status === 'open' && !t.kind.startsWith('deadline')
    );
    expect(open.map((t) => t.kind)).toEqual(['award_mismatch']);
    expect(await mine('2026-11-20')).toMatchObject([
      { phase: 'reconcile', dueToday: true },
    ]);
    await expect(
      RefundDocumentsService.record(
        claimId,
        { key: 'missing_decision:gone', owner: 'Karl' },
        { id: adminId }
      )
    ).rejects.toMatchObject({ status: 409 });

    await PayoutFlowService.updateDecision(
      claimId,
      d.id,
      { refundAmountEur: 4250 },
      { id: adminId }
    );
    // The amounts differed before: a manager approves the match.
    const [waiting] = await PayoutFlowService.releases(claimId);
    await PayoutFlowService.matchRelease(
      waiting.id,
      { note: 'Misread, the letter says 4250' },
      { id: adminId }
    );
    open = (await tasks()).filter((t) => t.status === 'open');
    expect(open.filter((t) => t.kind === 'award_mismatch')).toEqual([]);
    expect(await mine('2026-11-20')).toEqual([]);
  });
});

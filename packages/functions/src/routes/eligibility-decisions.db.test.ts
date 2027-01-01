/**
 * Eligibility after the order (migration 0089) against PostgreSQL: who asks,
 * who decides, what closing stops and what reopening brings back.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SESClient } from '@aws-sdk/client-ses';
import { Hono } from 'hono';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { logger } from '../utils/logger';
import {
  documents,
  auditLogs,
  lawFirms,
  profiles,
  users,
} from '../drizzle/schema/shared';
import { claimsTable, claimWorkflowStates } from '../drizzle/schema/claims';
import { eligibilityDecisions } from '../drizzle/schema/eligibility-decisions';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { DirectSubmissionService } from '../services/direct-submission';
import { ClaimReviewService } from '../services/claim-review';
import { releaseByPerson } from '../services/firm-release';
import { dateA1002, passChecks } from '../test/review-checks';
import { EligibilityDecisionsService } from '../services/eligibility-decisions';
import { StaffTaskSources } from '../services/staff-tasks/sources';
import { claimCase } from '../services/client-updates/case-columns';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import type { StaffRole } from '../utils/staff-roles';
import {
  decisionBody,
  filingWarning,
  outcomes,
} from '../../../../apps/admin/lib/eligibility-decision-rules';
import type { EligibilityState } from '../../../../apps/admin/lib/eligibility-decisions-api';
import admin from './admin';
import reviewAdmin from './claim-review-admin';
import eligibilityAdmin from './eligibility-decisions-admin';

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/admin/eligibility-decisions', eligibilityAdmin);
app.route('/api/admin/review', reviewAdmin);
app.route('/api/admin', admin);

const WHO = {
  manager: 'manager',
  case_manager: 'case_manager',
  caller: 'caller',
  client: null,
} as const satisfies Record<string, StaffRole | null>;
type Who = keyof typeof WHO;
const ids = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
const claimIds: string[] = [];
let firmId = '';
const today = todayBerlin();
const later = addDaysIso(today, 200);

async function makeClaim(
  over: Partial<typeof claimsTable.$inferInsert> = {}
): Promise<string> {
  const [row] = await db
    .insert(claimsTable)
    .values({
      userId: ids.client,
      caseType: 'drv_refund',
      handlingRoute: 'law_firm',
      status: 'processing',
      workflowState: 'processing',
      reviewStatus: 'approved',
      firstName: 'Mei',
      lastName: 'Tanaka',
      lawFirmId: firmId,
      submittedAt: new Date(),
      ...over,
    })
    .returning();
  claimIds.push(row.id);
  return row.id;
}
const released = (over: object = {}) => ({
  lawFirmReleasedAt: new Date(),
  lawFirmAssignedAt: new Date(),
  submissionPackS3Key: `test/${tag}/${Math.random()}.pdf`,
  ...over,
});
const row = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];
const tasks = (id: string) =>
  db.select().from(staffTasks).where(eq(staffTasks.claimId, id));

async function call(who: Who, method: string, path: string, body?: unknown) {
  const res = await app.request(`/api/admin${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who]}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const base = (id: string) => `/eligibility-decisions/claims/${id}`;
const state = async (id: string, who: Who = 'manager') =>
  (await call(who, 'GET', base(id))).body.eligibility as EligibilityState;
const request = (who: Who, id: string) =>
  call(who, 'POST', `${base(id)}/requests`, {
    finding: 'Counts 61 months',
    reviewerId: ids.manager,
  });
const decide = (who: Who, id: string, body: object) =>
  call(who, 'POST', `${base(id)}/decisions`, { reason: 'Checked', ...body });
const close = (id: string, body: object = {}) =>
  decide('manager', id, {
    outcome: 'closed_ineligible',
    confirmed: true,
    ...body,
  });
const reopen = (who: Who, id: string, body: object = {}) =>
  call(who, 'POST', `${base(id)}/reopen`, {
    reason: 'New record from the office',
    nextAction: 'Check the insurance record',
    ...body,
  });

let mails: ReturnType<typeof vi.spyOn>;
let info: ReturnType<typeof vi.spyOn>;
beforeAll(async () => {
  mails = vi
    .spyOn(SESClient.prototype, 'send')
    .mockImplementation((async () => ({})) as any);
  info = vi.spyOn(logger, 'info');
  for (const who of Object.keys(WHO) as Who[]) {
    const staffRole: StaffRole | null = WHO[who];
    const role = staffRole ? 'admin' : 'user';
    const [u] = await db
      .insert(users)
      .values({
        email: `eligibility-${who}-${tag}@example.com`,
        emailVerified: true,
        role,
      })
      .returning();
    await db
      .insert(profiles)
      .values({ userId: u.id, firstName: 'Test', lastName: who });
    if (staffRole)
      await db.insert(staffRoles).values({ userId: u.id, role: staffRole });
    ids[who] = u.id;
    tokens[who] = AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role,
    }).accessToken;
  }
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Eligibility Test ${tag}` })
    .returning();
  firmId = firm.id;
});

afterAll(async () => {
  vi.restoreAllMocks();
  const all = Object.values(ids);
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(profiles).where(inArray(profiles.userId, all));
  await db.delete(documents).where(inArray(documents.userId, all));
  await db.delete(users).where(inArray(users.id, all));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
});

/** Nothing may be written to the client or the firm. */
const nothingSent = () => {
  expect(mails).not.toHaveBeenCalled();
  expect(
    info.mock.calls.filter((c: unknown[]) =>
      String(c[0]).startsWith('[Email] Would send')
    )
  ).toEqual([]);
};

describe('request', () => {
  it('a case manager asks, a manager gets one task, the claim goes on', async () => {
    const id = await makeClaim();
    const res = await request('case_manager', id);
    expect(res.status).toBe(200);
    expect(res.body.eligibility.openRequest.reason).toBe('Counts 61 months');
    expect(res.body.eligibility.allowed).toMatchObject({
      request: true,
      decide: false,
      reopen: false,
    });
    expect((await row(id)).status).toBe('processing');
    expect(await tasks(id)).toMatchObject([
      { type: 'internal_review', ownerId: ids.manager },
    ]);
    expect((await request('case_manager', id)).status).toBe(409);
    expect((await request('caller', id)).status).toBe(403);
    nothingSent();
  });

  it('is for open GPR claims only', async () => {
    const bav = await makeClaim({ caseType: 'bav_cashout' });
    expect((await request('case_manager', bav)).status).toBe(400);
    const done = await makeClaim({ status: 'completed' });
    expect((await request('manager', done)).status).toBe(409);
  });
});

describe('decide', () => {
  it('only a manager decides', async () => {
    const id = await makeClaim();
    for (const outcome of ['eligible', 'closed_ineligible'])
      expect(
        (await decide('case_manager', id, { outcome, confirmed: true })).status
      ).toBe(403);
    expect((await row(id)).status).toBe('processing');
  });

  it('the quick reject is gone for GPR claims, not for the others', async () => {
    const gpr = await makeClaim();
    const put = (id: string) =>
      call('manager', 'PUT', `/claims/${id}/status`, { status: 'rejected' });
    expect(await put(gpr)).toMatchObject({
      status: 409,
      body: { code: 'use_eligibility_review' },
    });
    expect((await row(gpr)).status).toBe('processing');
    const bav = await makeClaim({ caseType: 'bav_cashout' });
    expect((await put(bav)).status).toBe(200);
  });

  it('eligible: answers the question and closes its task', async () => {
    const id = await makeClaim();
    await request('case_manager', id);
    const res = await decide('manager', id, { outcome: 'eligible' });
    expect(res.status).toBe(200);
    expect(res.body.eligibility).toMatchObject({
      openRequest: null,
      label: null,
    });
    expect(
      (await tasks(id)).filter((t) => t.type === 'internal_review')
    ).toMatchObject([{ status: 'done' }]);
    expect((await row(id)).status).toBe('processing');
  });

  it('eligible later: stays open, waits for the date, is taken back from the firm', async () => {
    const id = await makeClaim(
      released({
        submissionPackS3Key: null,
        fileFrom: today,
        fileFromConfirmSentAt: new Date(),
      })
    );
    for (const earliestFilingDate of [undefined, today, 'soon'])
      expect(
        (
          await decide('manager', id, {
            outcome: 'eligible_later',
            earliestFilingDate,
          })
        ).status
      ).toBe(400);
    const res = await decide('manager', id, {
      outcome: 'eligible_later',
      earliestFilingDate: later,
    });
    expect(res.body.eligibility).toMatchObject({
      label: 'Waiting for eligibility',
      waitingUntil: later,
    });
    expect(await row(id)).toMatchObject({
      status: 'processing',
      fileFrom: later,
      fileFromConfirmSentAt: null,
      lawFirmReleasedAt: null,
      submissionPackS3Key: null,
    });
    nothingSent();
  });

  it('eligible later: an outdated page is refused, like a closing', async () => {
    const id = await makeClaim(released({ lawFirmDownloadedAt: new Date() }));
    const wait = { outcome: 'eligible_later', earliestFilingDate: later };
    expect(
      await decide('manager', id, { ...wait, filingState: 'released' })
    ).toMatchObject({ status: 409, body: { code: 'filing_state_changed' } });
    expect((await row(id)).fileFrom).toBeNull();
    expect((await state(id)).entries).toEqual([]);
    expect(
      (await decide('manager', id, { ...wait, filingState: 'downloaded' }))
        .status
    ).toBe(200);
  });

  it('eligible later: decision, date and release are saved together or not at all', async () => {
    const id = await makeClaim(released());
    const wait = { outcome: 'eligible_later', earliestFilingDate: later };
    // The date used to be a save of its own, after the decision.
    const date = vi
      .spyOn(ClaimReviewService, 'setFileFrom')
      .mockRejectedValue(new Error('down'));
    const last = vi
      .spyOn(StaffTaskSources, 'reviewChanged')
      .mockRejectedValueOnce(new Error('down'));
    expect((await decide('manager', id, wait)).status).toBe(500);
    expect(await row(id)).toMatchObject({
      fileFrom: null,
      reviewStatus: 'approved',
      lawFirmReleasedAt: expect.any(Date),
      submissionPackS3Key: expect.any(String),
    });
    expect((await state(id)).entries).toEqual([]);
    expect((await decide('manager', id, wait)).status).toBe(200);
    expect((await row(id)).fileFrom).toBe(later);
    date.mockRestore();
    last.mockRestore();
  });

  it('eligible later: on the date it is released only after a new check, by a person', async () => {
    const id = await makeClaim(
      released({
        submissionPackS3Key: null,
        dateOfBirth: '1990-03-12',
        nationality: 'JP',
        passportNumber: 'X0000000',
        placeOfBirth: 'Osaka',
        currentAddressLine1: '1 Example Road',
        currentCity: 'Osaka',
        currentPostalCode: '530-0001',
        currentCountry: 'JP',
        germanStreet: 'Musterstraße 1',
        germanPostalCode: '10115',
        germanCity: 'Berlin',
        moveOutDate: '2023-01-31',
        vsnr: '65120390S512',
        sex: 'female',
        germanContributionMonths: 38,
      })
    );
    await decide('manager', id, {
      outcome: 'eligible_later',
      earliestFilingDate: later,
    });
    expect((await row(id)).reviewStatus).toBe('pending');
    expect(
      (await tasks(id)).filter((t) => t.type === 'application_review')
    ).toMatchObject([{ status: 'open' }]);
    const theDay = new Date(`${addDaysIso(later, 1)}T12:00:00Z`);
    await ClaimReviewService.runDaily(theDay);
    expect((await row(id)).lawFirmReleasedAt).toBeNull();
    await passChecks(id, ids.manager);
    expect(await ClaimReviewService.approve(id, ids.manager)).toMatchObject({
      released: false,
      block: 'file_from',
    });
    await ClaimReviewService.runDaily(theDay);
    expect((await row(id)).lawFirmReleasedAt).toBeNull();
    await dateA1002(id, theDay);
    expect(await releaseByPerson(id, ids.manager, theDay)).toMatchObject({
      released: true,
      block: null,
    });
    expect((await row(id)).lawFirmReleasedAt).not.toBeNull();
  });

  describe('the filing date', () => {
    const save = (who: Who, id: string, fileFrom: string | null) =>
      call(who, 'PUT', `/review/claims/${id}/file-from`, { fileFrom });
    const other = addDaysIso(today, 90);
    const wait = (id: string) =>
      decide('manager', id, {
        outcome: 'eligible_later',
        earliestFilingDate: later,
      });

    it('decided by a manager: changed by a manager only', async () => {
      const id = await makeClaim();
      expect((await save('case_manager', id, other)).body.review).toMatchObject(
        {
          fileFrom: other,
          fileFromDecided: false,
        }
      );
      await wait(id);
      for (const date of [other, null]) {
        const r = await save('case_manager', id, date);
        expect(r.status).toBe(403);
        expect(r.body.error).toMatch(/only a manager can set, change or clear/);
      }
      expect((await row(id)).fileFrom).toBe(later);
      // The same date again changes nothing.
      expect((await save('case_manager', id, later)).body.review).toMatchObject(
        {
          fileFromDecided: true,
        }
      );
      expect((await save('manager', id, other)).status).toBe(200);
      // The date a manager put in its place is a manager's, too.
      expect((await save('case_manager', id, later)).status).toBe(403);
      expect((await row(id)).fileFrom).toBe(other);
    });

    it('a manager took the date off: still a manager only', async () => {
      const id = await makeClaim();
      await wait(id);
      const off = await save('manager', id, null);
      expect(off.body.review).toMatchObject({
        fileFrom: null,
        fileFromDecided: true,
      });
      expect((await save('case_manager', id, other)).status).toBe(403);
      expect((await row(id)).fileFrom).toBeNull();
      expect((await save('manager', id, other)).status).toBe(200);
      expect((await save('case_manager', id, null)).status).toBe(403);
    });

    it('free again once the claim is eligible', async () => {
      const eligible = await makeClaim();
      await wait(eligible);
      await decide('manager', eligible, { outcome: 'eligible' });
      expect((await save('case_manager', eligible, null)).status).toBe(200);
    });

    it('closing and opening again does not free it', async () => {
      const id = await makeClaim();
      await wait(id);
      await close(id);
      await reopen('manager', id);
      expect((await save('case_manager', id, null)).status).toBe(403);
    });
  });

  it('eligible later: no direct pack goes out before the date', async () => {
    const id = await makeClaim({ handlingRoute: 'direct' });
    await decide('manager', id, {
      outcome: 'eligible_later',
      earliestFilingDate: later,
    });
    expect(
      await EligibilityDecisionsService.waitingUntilDate(await row(id))
    ).toBe(later);
    await expect(
      DirectSubmissionService.release(id, { id: ids.manager } as any)
    ).rejects.toThrow(`waits for eligibility until ${later}`);
  });

  it('eligible later is refused once the application is posted', async () => {
    const id = await makeClaim(released({ lawFirmSubmittedAt: new Date() }));
    const res = await decide('manager', id, {
      outcome: 'eligible_later',
      earliestFilingDate: later,
    });
    expect(res).toMatchObject({ status: 409, body: { code: 'posted' } });
  });
});

describe('close', () => {
  it('needs a reason and the confirmation', async () => {
    const id = await makeClaim();
    expect((await close(id, { reason: ' ' })).status).toBe(400);
    expect((await close(id, { confirmed: false })).body.code).toBe(
      'not_confirmed'
    );
    expect((await row(id)).status).toBe('processing');
  });

  it('closes from submitted, stops the release and writes to nobody', async () => {
    const id = await makeClaim(
      released({ status: 'submitted', workflowState: 'submitted' })
    );
    const other = await makeClaim(released());
    await request('case_manager', id);
    const res = await close(id);
    expect(res.body.eligibility).toMatchObject({
      label: 'Closed – Ineligible',
      openRequest: null,
      allowed: { request: false, decide: false, reopen: true },
    });
    expect(await row(id)).toMatchObject({
      status: 'rejected',
      lawFirmReleasedAt: null,
    });
    const timeline = await db
      .select()
      .from(claimWorkflowStates)
      .where(eq(claimWorkflowStates.claimId, id));
    expect(timeline.map((t) => (t.metadata as any)?.closing)).toContain(
      'closed_ineligible'
    );
    // The same person's other claim is not touched.
    expect(await row(other)).toMatchObject({
      status: 'processing',
      lawFirmReleasedAt: expect.any(Date),
    });
    expect((await close(id)).status).toBe(409);
    nothingSent();
  });

  it('is refused when the firm downloaded the pack since the page was opened', async () => {
    const id = await makeClaim(released({ lawFirmDownloadedAt: new Date() }));
    expect(await close(id, { filingState: 'released' })).toMatchObject({
      status: 409,
      body: { code: 'filing_state_changed' },
    });
    expect((await close(id, { filingState: 'downloaded' })).status).toBe(200);
    const [d] = await db
      .select()
      .from(eligibilityDecisions)
      .where(eq(eligibilityDecisions.claimId, id));
    expect(d).toMatchObject({
      filingState: 'downloaded',
      previousStatus: 'processing',
      decidedBy: ids.manager,
    });
  });

  it('a rejection by the pension office is its own closing, after posting only', async () => {
    const unposted = await makeClaim(released());
    const office = { outcome: 'closed_office_rejection' };
    expect((await close(unposted, office)).body.code).toBe('not_posted');
    const id = await makeClaim(released({ lawFirmSubmittedAt: new Date() }));
    expect((await close(id, office)).body.eligibility.label).toBe(
      'Rejected by pension office'
    );
  });
});

describe('reopen', () => {
  it('a manager reopens with reason and next action; nothing is released by itself', async () => {
    const id = await makeClaim({
      status: 'submitted',
      workflowState: 'submitted',
    });
    await close(id);
    expect((await reopen('case_manager', id)).status).toBe(403);
    expect((await reopen('manager', id, { nextAction: '' })).status).toBe(400);
    const res = await reopen('manager', id);
    expect(res.status).toBe(200);
    expect(await row(id)).toMatchObject({
      status: 'submitted',
      workflowState: 'submitted',
      reviewStatus: 'pending',
      lawFirmReleasedAt: null,
    });
    expect(
      res.body.eligibility.entries.map((e: { kind: string }) => e.kind)
    ).toEqual(['reopened', 'closed_ineligible']);
    expect(
      (await tasks(id)).filter((t) => t.title === 'Check the insurance record')
    ).toMatchObject([
      { type: 'general', status: 'open', ownerId: ids.manager },
    ]);
    expect((await reopen('manager', id)).status).toBe(409);
    nothingSent();
  });

  it('a pack the firm still had cannot be sent after reopening', async () => {
    const id = await makeClaim(released({ lawFirmDownloadedAt: new Date() }));
    await close(id);
    await reopen('manager', id);
    expect(await row(id)).toMatchObject({
      status: 'processing',
      lawFirmReleasedAt: expect.any(Date),
      lawFirmStoppedAt: expect.any(Date),
      submissionPackS3Key: null,
      reviewStatus: 'pending',
    });
  });

  it('a posted claim keeps its check and its posting', async () => {
    const at = new Date();
    const id = await makeClaim(released({ lawFirmSubmittedAt: at }));
    await close(id);
    await reopen('manager', id);
    expect(await row(id)).toMatchObject({
      status: 'processing',
      reviewStatus: 'approved',
      lawFirmSubmittedAt: at,
    });
  });

  it('a claim the client stopped stays closed', async () => {
    const id = await makeClaim({
      status: 'rejected',
      workflowState: 'rejected',
    });
    await db.insert(claimWorkflowStates).values({
      claimId: id,
      state: 'rejected',
      previousState: 'submitted',
      triggeredBy: 'user',
      metadata: { action: 'confirm_stop' },
    });
    expect((await state(id)).label).toBe('Withdrawn by customer');
    expect((await reopen('manager', id)).status).toBe(409);
    expect((await row(id)).status).toBe('rejected');
  });

  it('a claim the client stopped stays closed after staff edited it', async () => {
    for (const by of ['workflow row', 'stop reason']) {
      const id = await makeClaim({
        status: 'rejected',
        workflowState: 'rejected',
      });
      if (by === 'workflow row')
        await db.insert(claimWorkflowStates).values({
          claimId: id,
          state: 'rejected',
          previousState: 'submitted',
          triggeredBy: 'user',
          metadata: { action: 'confirm_stop' },
          createdAt: new Date(Date.now() - 60_000),
        });
      else
        await db
          .update(claimCase)
          .set({ clientUpdateStopReason: 'client_stopped' })
          .where(eq(claimCase.id, id));
      await db.insert(claimWorkflowStates).values({
        claimId: id,
        state: 'rejected',
        previousState: 'rejected',
        triggeredBy: 'admin',
        metadata: { action: 'admin_client_details_update' },
      });
      expect((await state(id)).label, by).toBe('Withdrawn by customer');
      expect((await reopen('manager', id)).status, by).toBe(409);
      expect((await row(id)).status).toBe('rejected');
    }
  });

  it('a claim closed before this existed can be reopened', async () => {
    const id = await makeClaim({
      status: 'rejected',
      workflowState: 'rejected',
    });
    expect((await state(id)).label).toBeNull();
    expect((await reopen('manager', id)).status).toBe(200);
    expect((await row(id)).status).toBe('processing');
  });
});

describe('form on the claim page', () => {
  const s = (filingState: any, office = false) =>
    ({
      filingState,
      allowed: { closeOfficeRejection: office },
    }) as EligibilityState;
  it('offers what fits and asks for what is missing', () => {
    expect(outcomes(s('released'))).toEqual([
      'eligible',
      'eligible_later',
      'closed_ineligible',
    ]);
    expect(outcomes(s('posted', true))).toEqual([
      'eligible',
      'closed_ineligible',
      'closed_office_rejection',
    ]);
    const form = {
      outcome: 'closed_ineligible' as const,
      reason: 'x',
      date: '',
      confirmed: false,
    };
    expect(decisionBody(form, 'released', today)).toBeNull();
    expect(
      decisionBody({ ...form, confirmed: true }, 'released', today)
    ).toMatchObject({ confirmed: true, filingState: 'released' });
    const wait = { ...form, outcome: 'eligible_later' as const };
    expect(
      decisionBody({ ...wait, date: today }, 'released', today)
    ).toBeNull();
    expect(
      decisionBody({ ...wait, date: later }, 'released', today)
    ).toMatchObject({ earliestFilingDate: later, filingState: 'released' });
    expect(filingWarning('not_released')).toBeNull();
    expect(filingWarning('downloaded')).toContain('cannot be recalled');
  });
});

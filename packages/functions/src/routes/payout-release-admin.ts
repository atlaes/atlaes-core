/**
 * One release in the admin: bank change after signing (launch handover
 * ch. 08). Mounted by routes/payout-admin.ts, which checks the sign-in and
 * the staff role; the closed-case rule covers `/claims/:id`.
 *
 *   GET   /claims/:id/releases/:releaseId     the payout detail, bank data masked
 *   POST  /claims/:id/releases/:releaseId/bank-details { version } — the
 *                          signed beneficiary in full; logged
 *   POST  /claims/:id/releases/:releaseId/instruction { version } — link to
 *                          the signed PDF; logged
 *   POST  /claims/:id/releases/:releaseId/transfer-reports/:reportId/answer
 *                          { outcome, note, paidOn? } — managers
 *   GET   /claims/:id/bank-changes            holds and instructions per release
 *   POST  /claims/:id/releases/:releaseId/bank-change
 *                          { reason, execution, firmReason? } — hold at once
 *   POST  …/bank-change/reopen     { note } — client enters a new account
 *   POST  …/bank-change/reconcile  { note, sent: [{ lineId, paidOn }],
 *                                    onward? } — managers; paidOn null takes
 *                                    a replaced transfer's record back
 *   POST  …/bank-change/lift       { note, seen: { holdId,
 *                                    instructionVersion } } — managers
 *   GET   /claims/:id/returned-payments       per release (ch. 09)
 *   POST  /claims/:id/releases/:releaseId/returned { reason, lineId? }
 *   POST  …/returned/check      where the money is, how much came back
 *   POST  …/returned/authorise  managers: it may be sent again
 *   POST  …/returned/close      managers: not sent, a mistake, sent again
 *   GET   …/assignment             what the payment has set off on this case
 *   POST  …/assignment/stop        { reason, uncertain? } — wrong case?
 *   POST  …/assignment/undo        { reason, evidence, nothingSent? } — managers
 *   POST  …/assignment/resume      { reason } — managers
 *   POST  …/assignment/money-back  { reason, nothingSent? } — managers: all
 *                          of it came back, take it off this case
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { requireCapability } from '../middleware/roles';
import { blankTypedText } from '../middleware/typed-text';
import { validateUuidParams } from '../middleware/validate-uuid';
import { BankChangeService } from '../services/payout-flow/bank-change';
import { PayoutReleaseDetailService } from '../services/payout-flow/release-detail';
import { ReturnedPaymentService } from '../services/payout-flow/returned-payments';
import { TransferReportService } from '../services/payout-flow/transfer-reports';
import { WrongAssignmentService } from '../services/payout-flow/wrong-assignment';
import { payoutFail, pid } from './payout';

const router = new Hono();

const actorOf = (c: Context) => {
  const u = c.get('user') as { id: string; email: string };
  return { id: u.id, email: u.email };
};
const body = async (c: Context): Promise<unknown> => {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
};
const bad = (c: Context, details: unknown) =>
  c.json({ success: false, error: 'Validation failed', details }, 400);

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const note = z.string().trim().min(5).max(1000);
const RELEASE = '/claims/:id/releases/:releaseId';
const ids = validateUuidParams('id', 'releaseId');
router.use(`${RELEASE}/*`, blankTypedText);

router.get(RELEASE, ids, async (c) => {
  try {
    return c.json({
      success: true,
      detail: await PayoutReleaseDetailService.get(
        pid(c, 'id'),
        pid(c, 'releaseId')
      ),
    });
  } catch (error) {
    return payoutFail(c, error, 'Admin payout detail');
  }
});

// A POST: looking is logged, and a closed case refuses it to everyone who
// may not work on it (middleware/closed-case-guard.ts).
router.post(
  `${RELEASE}/bank-details`,
  ids,
  requireCapability('payout.bank_details'),
  async (c) => {
    const parsed = z
      .object({ version: z.number().int().positive() })
      .safeParse(await body(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      const details = await PayoutReleaseDetailService.bankDetails(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        parsed.data.version,
        actorOf(c)
      );
      c.header('Cache-Control', 'no-store');
      return c.json({ success: true, details });
    } catch (error) {
      return payoutFail(c, error, 'Admin payout bank details');
    }
  }
);

// The signed PDF shows the account: same right, same log.
router.post(
  `${RELEASE}/instruction`,
  ids,
  requireCapability('payout.bank_details'),
  async (c) => {
    const parsed = z
      .object({ version: z.number().int().positive() })
      .safeParse(await body(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      const file = await PayoutReleaseDetailService.instructionFile(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        parsed.data.version,
        actorOf(c)
      );
      c.header('Cache-Control', 'no-store');
      return c.json({ success: true, ...file });
    } catch (error) {
      return payoutFail(c, error, 'Admin payout instruction');
    }
  }
);

// The law firm's refused "Mark paid": did the money leave?
router.post(
  `${RELEASE}/transfer-reports/:reportId/answer`,
  validateUuidParams('id', 'releaseId', 'reportId'),
  requireCapability('payout_hold.release'),
  async (c) => {
    const parsed = z
      .object({
        outcome: z.enum(['sent', 'not_sent']),
        paidOn: isoDate.optional(),
        note,
      })
      .safeParse(await body(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      const result = await TransferReportService.answer(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        pid(c, 'reportId'),
        parsed.data,
        actorOf(c)
      );
      return c.json({ success: true, ...result });
    } catch (error) {
      return payoutFail(c, error, 'Admin transfer report');
    }
  }
);

router.get('/claims/:id/bank-changes', validateUuidParams('id'), async (c) => {
  try {
    return c.json({
      success: true,
      releases: await BankChangeService.views(pid(c, 'id')),
    });
  } catch (error) {
    return payoutFail(c, error, 'Admin bank changes');
  }
});

router.post(`${RELEASE}/bank-change`, ids, async (c) => {
  const parsed = z
    .object({
      reason: note,
      firmReason: z.string().trim().max(200).nullish(),
      execution: z.enum(['not_started', 'uncertain']),
    })
    .safeParse(await body(c));
  if (!parsed.success) return bad(c, parsed.error.flatten());
  try {
    const result = await BankChangeService.request(
      pid(c, 'id'),
      pid(c, 'releaseId'),
      parsed.data,
      actorOf(c)
    );
    return c.json({ success: true, ...result });
  } catch (error) {
    return payoutFail(c, error, 'Admin bank change');
  }
});

router.post(`${RELEASE}/bank-change/reopen`, ids, async (c) => {
  const parsed = z.object({ note }).safeParse(await body(c));
  if (!parsed.success) return bad(c, parsed.error.flatten());
  try {
    const result = await BankChangeService.reopen(
      pid(c, 'id'),
      pid(c, 'releaseId'),
      parsed.data,
      actorOf(c)
    );
    return c.json({ success: true, ...result });
  } catch (error) {
    return payoutFail(c, error, 'Admin bank change reopen');
  }
});

router.post(
  `${RELEASE}/bank-change/reconcile`,
  ids,
  requireCapability('payout_hold.release'),
  async (c) => {
    const parsed = z
      .object({
        note,
        sent: z
          .array(
            z.object({
              lineId: z.string().uuid(),
              paidOn: isoDate.nullable(),
            })
          )
          .max(10)
          .default([]),
        onward: z
          .object({
            amount: z.number().positive(),
            currency: z.string().trim().length(3),
            transferDate: isoDate,
          })
          .nullish(),
      })
      .safeParse(await body(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      await BankChangeService.reconcile(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        parsed.data,
        actorOf(c)
      );
      return c.json({ success: true });
    } catch (error) {
      return payoutFail(c, error, 'Admin bank change reconcile');
    }
  }
);

router.post(
  `${RELEASE}/bank-change/lift`,
  ids,
  requireCapability('payout_hold.release'),
  async (c) => {
    const parsed = z
      .object({
        note,
        seen: z.object({
          holdId: z.string().uuid(),
          instructionVersion: z.number().int().positive(),
        }),
      })
      .safeParse(await body(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      const result = await BankChangeService.lift(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        parsed.data,
        actorOf(c)
      );
      return c.json({ success: true, ...result });
    } catch (error) {
      return payoutFail(c, error, 'Admin bank change lift');
    }
  }
);

// ------------------------------------------------ returned payments (ch. 09)

router.get(
  '/claims/:id/returned-payments',
  validateUuidParams('id'),
  async (c) => {
    try {
      return c.json({
        success: true,
        releases: await ReturnedPaymentService.views(pid(c, 'id')),
      });
    } catch (error) {
      return payoutFail(c, error, 'Admin returned payments');
    }
  }
);

router.post(`${RELEASE}/returned`, ids, async (c) => {
  const parsed = z
    .object({ reason: note, lineId: z.string().uuid().nullish() })
    .safeParse(await body(c));
  if (!parsed.success) return bad(c, parsed.error.flatten());
  try {
    const result = await ReturnedPaymentService.record(
      pid(c, 'id'),
      pid(c, 'releaseId'),
      parsed.data,
      actorOf(c)
    );
    return c.json({ success: true, ...result });
  } catch (error) {
    return payoutFail(c, error, 'Admin returned payment');
  }
});

router.post(`${RELEASE}/returned/check`, ids, async (c) => {
  const parsed = z
    .object({
      location: z.enum(['law_firm', 'summitfx', 'unknown']),
      returnedAmount: z.number().positive().max(10_000_000_000).nullable(),
      returnedCurrency: z.string().trim().length(3).nullish(),
      returnedOn: isoDate.nullable(),
      evidence: note,
      atlaesError: z.boolean(),
    })
    .safeParse(await body(c));
  if (!parsed.success) return bad(c, parsed.error.flatten());
  try {
    await ReturnedPaymentService.check(
      pid(c, 'id'),
      pid(c, 'releaseId'),
      parsed.data,
      actorOf(c)
    );
    return c.json({ success: true });
  } catch (error) {
    return payoutFail(c, error, 'Admin returned payment check');
  }
});

router.post(
  `${RELEASE}/returned/authorise`,
  ids,
  requireCapability('payout_hold.release'),
  async (c) => {
    const parsed = z
      .object({
        note,
        bankDetailsChecked: z.literal(true),
        coverOn: isoDate.nullish(),
        seen: z.object({
          returnId: z.string().uuid(),
          instructionVersion: z.number().int().positive(),
          retryEur: z.number().positive(),
        }),
      })
      .safeParse(await body(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      const result = await ReturnedPaymentService.authorise(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        parsed.data,
        actorOf(c)
      );
      return c.json({ success: true, ...result });
    } catch (error) {
      return payoutFail(c, error, 'Admin returned payment authority');
    }
  }
);

router.post(
  `${RELEASE}/returned/close`,
  ids,
  requireCapability('payout_hold.release'),
  async (c) => {
    const parsed = z
      .object({
        outcome: z.enum(['not_sent', 'mistake', 'sent_again']),
        note,
        seen: z.object({ returnId: z.string().uuid() }),
      })
      .safeParse(await body(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      const result = await ReturnedPaymentService.close(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        parsed.data,
        actorOf(c)
      );
      return c.json({ success: true, ...result });
    } catch (error) {
      return payoutFail(c, error, 'Admin returned payment end');
    }
  }
);

// ------------------------------------------- wrong assignments (ch. 07)

router.get(`${RELEASE}/assignment`, ids, async (c) => {
  try {
    return c.json({
      success: true,
      assignment: await WrongAssignmentService.view(
        pid(c, 'id'),
        pid(c, 'releaseId')
      ),
    });
  } catch (error) {
    return payoutFail(c, error, 'Admin assignment');
  }
});

router.post(`${RELEASE}/assignment/stop`, ids, async (c) => {
  const parsed = z
    .object({ reason: note, uncertain: z.boolean().optional() })
    .safeParse(await body(c));
  if (!parsed.success) return bad(c, parsed.error.flatten());
  try {
    const result = await WrongAssignmentService.stop(
      pid(c, 'id'),
      pid(c, 'releaseId'),
      parsed.data,
      actorOf(c)
    );
    return c.json({ success: true, ...result });
  } catch (error) {
    return payoutFail(c, error, 'Admin assignment stop');
  }
});

router.post(
  `${RELEASE}/assignment/undo`,
  ids,
  requireCapability('money.reassign'),
  async (c) => {
    const parsed = z
      .object({
        reason: note,
        evidence: note,
        nothingSent: z.boolean().optional(),
      })
      .safeParse(await body(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    const [claimId, releaseId] = [pid(c, 'id'), pid(c, 'releaseId')];
    try {
      // First of all nothing goes on, also when it cannot be undone now.
      const view = await WrongAssignmentService.view(claimId, releaseId);
      if (view.problem?.code !== 'already_undone')
        await WrongAssignmentService.stop(
          claimId,
          releaseId,
          parsed.data,
          actorOf(c)
        );
      const result = await WrongAssignmentService.undo(
        claimId,
        releaseId,
        parsed.data,
        actorOf(c)
      );
      return c.json({ success: true, ...result });
    } catch (error) {
      return payoutFail(c, error, 'Admin assignment undo');
    }
  }
);

router.post(
  `${RELEASE}/assignment/resume`,
  ids,
  requireCapability('money.reassign'),
  async (c) => {
    const parsed = z.object({ reason: note }).safeParse(await body(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      const result = await WrongAssignmentService.resume(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        parsed.data,
        actorOf(c)
      );
      return c.json({ success: true, ...result });
    } catch (error) {
      return payoutFail(c, error, 'Admin assignment resume');
    }
  }
);

router.post(
  `${RELEASE}/assignment/money-back`,
  ids,
  requireCapability('money.reassign'),
  async (c) => {
    const parsed = z
      .object({ reason: note, nothingSent: z.boolean().optional() })
      .safeParse(await body(c));
    if (!parsed.success) return bad(c, parsed.error.flatten());
    try {
      const result = await WrongAssignmentService.moneyBack(
        pid(c, 'id'),
        pid(c, 'releaseId'),
        parsed.data,
        actorOf(c)
      );
      return c.json({ success: true, ...result });
    } catch (error) {
      return payoutFail(c, error, 'Admin assignment money back');
    }
  }
);

export default router;

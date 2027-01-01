/**
 * Friend referrals (services/friend-referrals, task 131).
 *
 *  - `accountFriends` → /api/account/friend-referral
 *      GET  /          { referral } the card, or null; { question } whether
 *                      the pages ask for a friend's code
 *      POST /open      the card was shown: makes the code the first time
 *      PUT  /account   { releaseId, version } | { other: true }
 *      POST /code      { code } a friend gives a code, or confirms the one
 *                      that was given with their address
 *  - `publicFriends` → /api/friend-referrals
 *      GET  /          { open } do the public forms ask for a code
 *  - `adminFriends` → /api/admin/friend-referrals
 *      GET  /claims/:claimId            who introduced this client; no amounts
 *      POST /claims/:claimId/conflict   { note } holds the reward only
 *    managers (friend_rewards.decide):
 *      GET  /rewards?filter=todo|all, GET /introductions?search=&page=
 *      POST /introductions              { referrerEmail, friendEmail,
 *                                         introducedOn, note }
 *      POST /introductions/:id/withdraw { reason }
 *      POST /rewards/:id/approve        { note, seenReasons, partnerNotPaid }
 *      POST /rewards/:id/decline, /reopen  { note }; decline also takes an
 *                                       approval back until it is paid
 *      POST /rewards/:id/settle         { settledOn, note }
 *      POST /rewards/:id/late-payment   { settledOn, reason, madeAnyway } a
 *                                       transfer from before the refund was gone
 *      POST /rewards/:id/recovery       { decision: get_back|keep, note }
 *      POST /rewards/:id/bank-details   logged; a POST, so nothing caches it
 *
 * The code on the public forms comes in with routes/auth.ts and
 * routes/eligibility-leads.ts. Nothing here pays or writes to anyone.
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { rateLimiter } from '../middleware/rate-limiter';
import { requireCapability, requireRole } from '../middleware/roles';
import { blankTypedText } from '../middleware/typed-text';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  chooseAccount,
  clientCard,
  codeQuestion,
  enterCode,
  openCard,
} from '../services/friend-referrals/account';
import {
  FriendReferralError,
  friendCodeField,
} from '../services/friend-referrals/introductions';
import {
  approveReward,
  decideRecovery,
  declineReward,
  recordLatePayment,
  recordByStaff,
  reopenReward,
  reportConflict,
  settleReward,
  voidIntroduction,
} from '../services/friend-referrals/rewards';
import {
  claimReferral,
  listIntroductions,
  listRewards,
  rewardBankDetails,
} from '../services/friend-referrals/views';
import { OpsSettingsService } from '../services/ops-settings';
import { withPartnerRegister } from '../services/partner-register-store';
import { PayoutFlowError } from '../services/payout-flow';
import { HOLD_REASONS, type HoldReason } from '../utils/friend-referral-rules';
import { logger, toErrorMeta } from '../utils/logger';

const answer =
  (run: (c: Context) => Promise<object | void>) =>
  async (c: Context): Promise<Response> => {
    try {
      return c.json({ success: true, ...((await run(c)) ?? {}) });
    } catch (error) {
      if (error instanceof z.ZodError)
        return c.json(
          {
            success: false,
            error: error.issues[0]?.message ?? 'Validation failed',
          },
          400
        );
      if (
        error instanceof FriendReferralError ||
        error instanceof PayoutFlowError
      )
        return c.json(
          { success: false, error: error.message },
          error.status as 400
        );
      logger.error('Friend referral request failed', toErrorMeta(error));
      return c.json({ success: false, error: 'Request failed' }, 500);
    }
  };

const json = (c: Context) => c.req.json().catch(() => ({}));
const param = (c: Context, name: string) => c.req.param(name) as string;
const me = (c: Context) => c.get('user').id as string;

// ------------------------------------------------------------- the public

export const publicFriends = new Hono();
publicFriends.get(
  '/',
  answer(async (c) => {
    c.header('Cache-Control', 'public, max-age=60');
    return { open: (await OpsSettingsService.friendReferrals()).enabled };
  })
);

// ------------------------------------------------------------- the client

export const accountFriends = new Hono();
// The register, as a conflict with a partner is reported by name.
accountFriends.use('*', authMiddleware, withPartnerRegister);

accountFriends.get(
  '/',
  answer(async (c) => ({
    referral: await clientCard(me(c)),
    question: await codeQuestion(me(c)),
  }))
);
accountFriends.post(
  '/open',
  answer(async (c) => ({ referral: await openCard(me(c)) }))
);

const accountSchema = z.union([
  z.object({ other: z.literal(true) }),
  z.object({
    releaseId: z.string().uuid(),
    version: z.number().int().nonnegative(),
  }),
]);
accountFriends.put(
  '/account',
  answer(async (c) => {
    const parsed = accountSchema.safeParse(await json(c));
    if (!parsed.success)
      throw new FriendReferralError('Choose an account', 400);
    return {
      referral: await chooseAccount(
        me(c),
        'other' in parsed.data ? 'other' : parsed.data
      ),
    };
  })
);
accountFriends.post(
  '/code',
  // Codes cannot be tried out.
  rateLimiter({ windowMs: 60 * 60 * 1000, max: 10, keyGenerator: me }),
  answer(async (c) =>
    enterCode(me(c), friendCodeField.parse((await json(c)).code))
  )
);

// ------------------------------------------------------------------ staff

export const adminFriends = new Hono();
adminFriends.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('cases.work'),
  withPartnerRegister,
  blankTypedText
);
const manager = requireCapability('friend_rewards.decide');

const text = (message: string) =>
  z
    .string({ required_error: message, invalid_type_error: message })
    .trim()
    .min(3, message)
    .max(1000);
const optionalText = z
  .string()
  .trim()
  .max(1000)
  .nullish()
  .transform((v) => v || null);
const email = (message: string) =>
  z
    .string({ required_error: message })
    .trim()
    .toLowerCase()
    .email(message)
    .max(255);
const note = z.object({ note: text('Write the reason') });

adminFriends.get(
  '/claims/:claimId',
  validateUuidParams('claimId'),
  answer(async (c) => ({ referral: await claimReferral(param(c, 'claimId')) }))
);
adminFriends.post(
  '/claims/:claimId/conflict',
  validateUuidParams('claimId'),
  answer(async (c) => {
    const id = param(c, 'claimId');
    const body = z
      .object({ note: text('Describe the conflict') })
      .parse(await json(c));
    await reportConflict(id, body.note, me(c));
    return { referral: await claimReferral(id) };
  })
);

adminFriends.get(
  '/rewards',
  manager,
  answer((c) => listRewards(c.req.query('filter') === 'all' ? 'all' : 'todo'))
);
adminFriends.get(
  '/introductions',
  manager,
  answer((c) =>
    listIntroductions({
      search: c.req.query('search')?.slice(0, 200),
      page: z.coerce
        .number()
        .int()
        .min(1)
        .max(10_000)
        .catch(1)
        .parse(c.req.query('page')),
    })
  )
);
const introductionSchema = z.object({
  referrerEmail: email('Enter the e-mail address of the referrer'),
  friendEmail: email('Enter the e-mail address of the friend'),
  introducedOn: z.string({
    required_error: 'Enter the day of the introduction',
  }),
  note: text('Write what the introduction is based on'),
});
adminFriends.post(
  '/introductions',
  manager,
  answer(async (c) =>
    recordByStaff(introductionSchema.parse(await json(c)), me(c))
  )
);
adminFriends.post(
  '/introductions/:id/withdraw',
  manager,
  validateUuidParams('id'),
  answer(async (c) => {
    const { reason } = z
      .object({ reason: text('Write the reason') })
      .parse(await json(c));
    await voidIntroduction(param(c, 'id'), reason, me(c));
  })
);

const approval = z.object({
  note: optionalText,
  seenReasons: z
    .array(z.enum(Object.keys(HOLD_REASONS) as [HoldReason, ...HoldReason[]]))
    .max(10),
  partnerNotPaid: z.boolean().default(false),
});
const rewardId = [manager, validateUuidParams('id')] as const;
adminFriends.post(
  '/rewards/:id/approve',
  ...rewardId,
  answer(async (c) =>
    approveReward(param(c, 'id'), approval.parse(await json(c)), me(c))
  )
);
adminFriends.post(
  '/rewards/:id/decline',
  ...rewardId,
  answer(async (c) =>
    declineReward(param(c, 'id'), note.parse(await json(c)).note, me(c))
  )
);
adminFriends.post(
  '/rewards/:id/reopen',
  ...rewardId,
  answer(async (c) =>
    reopenReward(param(c, 'id'), note.parse(await json(c)).note, me(c))
  )
);
adminFriends.post(
  '/rewards/:id/settle',
  ...rewardId,
  answer(async (c) =>
    settleReward(
      param(c, 'id'),
      z
        .object({ settledOn: z.string(), note: optionalText })
        .parse(await json(c)),
      me(c)
    )
  )
);
adminFriends.post(
  '/rewards/:id/late-payment',
  ...rewardId,
  answer(async (c) =>
    recordLatePayment(
      param(c, 'id'),
      z
        .object({
          settledOn: z.string(),
          reason: text('Write the reason'),
          madeAnyway: optionalText.pipe(
            text('Write that the transfer was made anyway').nullable()
          ),
        })
        .parse(await json(c)),
      me(c)
    )
  )
);
adminFriends.post(
  '/rewards/:id/recovery',
  ...rewardId,
  answer(async (c) =>
    decideRecovery(
      param(c, 'id'),
      z
        .object({
          decision: z.enum(['get_back', 'keep']),
          note: text('Write the reason'),
        })
        .parse(await json(c)),
      me(c)
    )
  )
);
adminFriends.post(
  '/rewards/:id/bank-details',
  ...rewardId,
  answer(async (c) => {
    c.header('Cache-Control', 'no-store');
    return {
      details: await rewardBankDetails(param(c, 'id'), {
        id: me(c),
        email: c.get('user').email,
      }),
    };
  })
);

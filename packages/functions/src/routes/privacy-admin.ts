/**
 * Privacy requests and retention trial runs (GPR). Mounted at
 * /api/admin/privacy. Closed to the caller role (middleware/
 * caller-routes.ts). Nothing here sends, deletes or masks anything; the
 * deletion of approved items is in routes/retention-delete-admin.ts.
 *
 * Staff who work on cases, also on closed ones:
 *   POST /requests
 *   GET  /requests/for-claim/:id, /requests/for-lead/:id, /requests/:id
 *   POST /requests/:id/notes               { note }
 * Managers (privacy.manage):
 *   GET  /requests?view=open|completed&page=
 *   GET  /requests/:id/records             what there is about the person
 *   PATCH /requests/:id
 *   POST /requests/:id/(identity|response-due|authorise-deletion|
 *                       complete|reopen)
 *   GET  /periods, PUT /periods/:key       { amount, confirm, note? }
 *   GET  /retention, PUT /retention        { automatic }
 *   POST /retention/batches                { cadence }
 *   GET  /retention/batches/:id, …/:id/items?class=&state=&page=
 *   POST /retention/batches/:id/(approve|dismiss|recheck)
 *   POST /retention/items/:id/set-aside    { reason }, null puts it back
 *   GET  /retention/claims/:id, POST …/:id/closures
 *   POST /retention/closures/:id/withdraw  { reason }
 *   POST /retention/claims/:id/given-up    { on, evidence }
 *   POST /retention/given-up/:id/withdraw  { reason }
 *   POST /retention/holds, /retention/holds/:id/release
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { OpsSettingsService } from '../services/ops-settings';
import { PrivacyPeriodsService } from '../services/privacy/periods';
import { PrivacyRequestsService } from '../services/privacy/requests';
import { recordGivenUp, withdrawGivenUp } from '../services/privacy/given-up';
import { RetentionService } from '../services/privacy/retention';
import {
  IDENTITY_STATUSES,
  REQUEST_CHANNELS,
  REQUEST_KINDS,
  REQUEST_OUTCOMES,
} from '../utils/privacy-requests';
import { RETENTION_CLASSES } from '../utils/privacy-periods';
import { CLOSURE_KINDS, HOLD_KINDS } from '../utils/retention-rules';
import { answer } from './privacy-answer';
import retentionDeleteAdmin from './retention-delete-admin';
import testDataAdmin from './test-data-admin';

const router = new Hono();
router.use('*', authMiddleware, requireRole('admin'));
const managers = requireCapability('privacy.manage');
router.route('/deletion', retentionDeleteAdmin);
router.route('/test-data', testDataAdmin);

const id = (c: Context) => c.req.param('id') as string;
const uuid = validateUuidParams('id');
const keys = <K extends string>(of: Record<K, unknown>) =>
  z.enum(Object.keys(of) as [K, ...K[]]);
const required = (message: string, max = 5000) =>
  z.string({ required_error: message }).trim().min(1, message).max(max);
const optional = (max = 5000) => z.string().trim().max(max).nullish();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const nothing = z.object({});
const page = z.coerce.number().int().min(1).optional();

// ---------------------------------------------------------------- requests

const createSchema = z.object({
  kind: keys(REQUEST_KINDS),
  claimId: z.string().uuid().nullish(),
  leadId: z.string().uuid().nullish(),
  personName: optional(255),
  personEmail: z
    .string()
    .trim()
    .max(255)
    .email('Enter a valid e-mail address')
    .or(z.literal(''))
    .nullish(),
  receivedOn: isoDate,
  receivedVia: keys(REQUEST_CHANNELS),
  detail: optional(),
  requestId: z.string().uuid().nullish(),
});

const patchSchema = z.object({
  status: z.enum(['new', 'waiting_for_person', 'in_progress']).optional(),
  actionTaken: optional(),
  exceptions: optional(),
  outstandingWork: optional(),
  completionEvidence: optional(),
  responseText: optional(10000),
  responseSentOn: isoDate.nullish(),
  responseChannel: keys(REQUEST_CHANNELS).nullish(),
});

router.get('/requests', managers, (c) =>
  answer(
    c,
    z.object({ view: z.enum(['open', 'completed']).default('open'), page }),
    (q, viewer) =>
      PrivacyRequestsService.list(
        { completed: q.view === 'completed', page: q.page },
        viewer
      )
  )
);
router.post('/requests', (c) =>
  answer(
    c,
    createSchema,
    async (data, viewer) => ({
      request: await PrivacyRequestsService.create(data, viewer),
    }),
    201
  )
);
router.get('/requests/for-claim/:id', uuid, (c) =>
  answer(c, nothing, async (_, viewer) => ({
    requests: await PrivacyRequestsService.ofRecord({ claimId: id(c) }, viewer),
  }))
);
router.get('/requests/for-lead/:id', uuid, (c) =>
  answer(c, nothing, async (_, viewer) => ({
    requests: await PrivacyRequestsService.ofRecord({ leadId: id(c) }, viewer),
  }))
);
router.get('/requests/:id', uuid, (c) =>
  answer(c, nothing, async (_, viewer) => ({
    request: await PrivacyRequestsService.get(id(c), viewer),
  }))
);
router.post('/requests/:id/notes', uuid, (c) =>
  answer(
    c,
    z.object({ note: required('Write the note') }),
    async (data, viewer) => ({
      request: await PrivacyRequestsService.addNote(id(c), data.note, viewer),
    })
  )
);
router.get('/requests/:id/records', managers, uuid, (c) =>
  answer(c, nothing, async (_, viewer) => ({
    records: await PrivacyRequestsService.linkedRecords(id(c), viewer),
  }))
);
router.patch('/requests/:id', managers, uuid, (c) =>
  answer(c, patchSchema, async (data, viewer) => ({
    request: await PrivacyRequestsService.update(id(c), data, viewer),
  }))
);
router.post('/requests/:id/identity', managers, uuid, (c) =>
  answer(
    c,
    z.object({ status: keys(IDENTITY_STATUSES), note: optional(1000) }),
    async (data, viewer) => ({
      request: await PrivacyRequestsService.setIdentity(id(c), data, viewer),
    })
  )
);
router.post('/requests/:id/response-due', managers, uuid, (c) =>
  answer(
    c,
    z.object({
      responseDueOn: isoDate,
      reason: required('Say why the date changes', 1000),
    }),
    async (data, viewer) => ({
      request: await PrivacyRequestsService.setResponseDue(id(c), data, viewer),
    })
  )
);
router.post('/requests/:id/authorise-deletion', managers, uuid, (c) =>
  answer(
    c,
    z.object({ note: required('Say what may be deleted and what is kept') }),
    async (data, viewer) => ({
      request: await PrivacyRequestsService.authoriseDeletion(
        id(c),
        data.note,
        viewer
      ),
    })
  )
);
router.post('/requests/:id/complete', managers, uuid, (c) =>
  answer(
    c,
    z.object({ outcome: keys(REQUEST_OUTCOMES) }),
    async (data, viewer) => ({
      request: await PrivacyRequestsService.complete(
        id(c),
        data.outcome,
        viewer
      ),
    })
  )
);
router.post('/requests/:id/reopen', managers, uuid, (c) =>
  answer(
    c,
    z.object({ reason: required('Say why the request is opened again', 1000) }),
    async (data, viewer) => ({
      request: await PrivacyRequestsService.reopen(id(c), data.reason, viewer),
    })
  )
);

// ----------------------------------------------------------------- periods

router.get('/periods', managers, (c) =>
  answer(c, nothing, async () => ({
    periods: await PrivacyPeriodsService.list(),
  }))
);
router.put('/periods/:key', managers, (c) =>
  answer(
    c,
    z.object({
      amount: z.number().int(),
      confirm: z.boolean().default(false),
      note: optional(500),
    }),
    async (data, viewer) => ({
      periods: await PrivacyPeriodsService.save(
        c.req.param('key') as string,
        data,
        viewer
      ),
    })
  )
);

// --------------------------------------------------------------- retention

const automatic = async () =>
  (await OpsSettingsService.retentionTrialRuns()).automatic;

router.get('/retention', managers, (c) =>
  answer(c, nothing, async () => ({
    automatic: await automatic(),
    batches: await RetentionService.list(),
    holds: await RetentionService.holds(),
  }))
);
router.put('/retention', managers, (c) =>
  answer(c, z.object({ automatic: z.boolean() }), async (data, viewer) => {
    await OpsSettingsService.set('retention_trial_runs', data, {
      id: viewer.id,
    });
    return { automatic: await automatic() };
  })
);
router.post('/retention/batches', managers, (c) =>
  answer(
    c,
    z.object({ cadence: z.enum(['quarterly', 'annual']) }),
    async (data, viewer) => ({
      // Never null: only automatic runs are limited to one.
      batch: await RetentionService.batch(
        (await RetentionService.prepare(data.cadence, viewer))!
      ),
    }),
    201
  )
);
router.get('/retention/batches/:id', managers, uuid, (c) =>
  answer(c, nothing, async () => ({
    batch: await RetentionService.batch(id(c)),
  }))
);
router.get('/retention/batches/:id/items', managers, uuid, (c) =>
  answer(
    c,
    z.object({
      class: keys(RETENTION_CLASSES).optional(),
      state: z
        .enum([
          'eligible',
          'excluded',
          'set_aside',
          'approved',
          'set_aside_before',
        ])
        .optional(),
      page,
    }),
    (q) => RetentionService.items(id(c), q)
  )
);
router.post('/retention/batches/:id/approve', managers, uuid, (c) =>
  answer(
    c,
    z.object({
      // All eligible items the manager saw.
      expected: z.array(z.string().uuid()),
      // The items set aside before that the manager saw and confirmed.
      setAsideBefore: z.array(z.string().uuid()).nullish(),
      note: optional(1000),
    }),
    async (data, viewer) => ({
      batch: await RetentionService.approve(id(c), data, viewer),
    })
  )
);
router.post('/retention/batches/:id/dismiss', managers, uuid, (c) =>
  answer(
    c,
    z.object({ reason: required('Say why this run is not used', 1000) }),
    async (data, viewer) => ({
      batch: await RetentionService.dismiss(id(c), data.reason, viewer),
    })
  )
);
router.post('/retention/batches/:id/recheck', managers, uuid, (c) =>
  answer(c, nothing, async (_, viewer) => ({
    batch: await RetentionService.recheck(id(c), viewer),
  }))
);
router.post('/retention/items/:id/set-aside', managers, uuid, (c) =>
  answer(
    c,
    z.object({ reason: z.string().trim().max(1000).nullable() }),
    async (data, viewer) => ({
      item: await RetentionService.setAside(id(c), data.reason, viewer),
    })
  )
);
router.get('/retention/claims/:id', managers, uuid, (c) =>
  answer(c, nothing, () => RetentionService.ofClaim(id(c)))
);
router.post('/retention/claims/:id/closures', managers, uuid, (c) =>
  answer(
    c,
    z.object({
      kind: keys(CLOSURE_KINDS),
      closedOn: isoDate,
      evidence: required('Say what shows that the contract ended'),
    }),
    (data, viewer) => RetentionService.recordClosure(id(c), data, viewer),
    201
  )
);
router.post('/retention/closures/:id/withdraw', managers, uuid, (c) =>
  answer(
    c,
    z.object({ reason: required('Say why this entry is withdrawn', 1000) }),
    ({ reason }, viewer) =>
      RetentionService.withdrawClosure(id(c), reason, viewer)
  )
);
router.post('/retention/claims/:id/given-up', managers, uuid, (c) =>
  answer(
    c,
    z.object({
      on: isoDate,
      evidence: required('Say what shows that the application was given up'),
    }),
    async (data, viewer) => {
      await recordGivenUp(id(c), data, viewer);
      return RetentionService.ofClaim(id(c));
    },
    201
  )
);
router.post('/retention/given-up/:id/withdraw', managers, uuid, (c) =>
  answer(
    c,
    z.object({ reason: required('Say why this entry is withdrawn', 1000) }),
    async ({ reason }, viewer) =>
      RetentionService.ofClaim(await withdrawGivenUp(id(c), reason, viewer))
  )
);
router.post('/retention/holds', managers, (c) =>
  answer(
    c,
    z.object({
      subject: z.object({
        type: z.enum(['claim', 'user', 'lead']),
        id: z.string().uuid(),
      }),
      class: keys(RETENTION_CLASSES).nullish(),
      kind: z.enum(HOLD_KINDS),
      reason: required('Say why these records are kept', 1000),
    }),
    async (data, viewer) => ({
      hold: await RetentionService.placeHold(data, viewer),
    }),
    201
  )
);
router.post('/retention/holds/:id/release', managers, uuid, (c) =>
  answer(
    c,
    z.object({ reason: required('Say why the hold ends', 1000) }),
    async (data, viewer) => ({
      hold: await RetentionService.releaseHold(id(c), data.reason, viewer),
    })
  )
);

export default router;

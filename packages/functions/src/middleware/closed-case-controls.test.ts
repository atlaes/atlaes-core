/**
 * The claim page's rule for closed cases (apps/admin has no test runner),
 * held against the guard: what the page offers is what the server takes.
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import {
  CLAIM_CONTROLS,
  CLOSED_CASE_REASON,
  closedCaseBlock,
  type ClaimControl,
} from '../../../../apps/admin/lib/closed-case-controls';
import { changeAllowedOnClosedCase } from './closed-case-guard';

const CLAIM = '/api/admin/claims/c1';
const UPDATES = '/api/admin/client-updates';
const PAYOUT = '/api/admin/payout';
const RELEASE = `${PAYOUT}/claims/c1/releases/r1`;

/** Every change the claim page sends, as in apps/admin/lib/*-api.ts. */
const REQUESTS: Record<ClaimControl, string[]> = {
  status: [`PUT ${CLAIM}/status`],
  handling: [`PUT ${CLAIM}/routing`],
  package: [`POST ${CLAIM}/package/regenerate`],
  firmRelease: [
    `POST ${CLAIM}/law-firm/release`,
    `POST ${CLAIM}/law-firm/rerelease`,
  ],
  postingDate: [`POST ${CLAIM}/law-firm/posting-date`],
  hold: [`POST ${CLAIM}/submission-hold/resolve`],
  correctionHold: ['open', 'answer', 'resume', 'settle'].map(
    (a) => `POST /api/admin/correction-holds/claims/c1/${a}`
  ),
  review: [
    'PUT /api/admin/review/claims/c1/checks',
    'PUT /api/admin/review/claims/c1/a1002-date',
    'POST /api/admin/review/claims/c1/approve',
    'POST /api/admin/review/claims/c1/request-correction',
    'POST /api/admin/review/claims/c1/close-correction',
    'PUT /api/admin/review/claims/c1/file-from',
    'POST /api/admin/review/claims/c1/documents/replace',
    'POST /api/admin/review/claims/c1/reset-pack',
  ],
  clientRequests: [
    'POST /api/admin/client-requests/claims/c1',
    'POST /api/admin/client-requests/claims/c1/form',
    ...['accept', 'close', 'reopen', 'dates', 'settle'].map(
      (a) => `POST /api/admin/client-requests/r1/${a}`
    ),
    'POST /api/admin/document-dispatches/claims/c1',
    'POST /api/admin/document-dispatches/claims/c1/files',
    'POST /api/admin/document-dispatches/claims/c1/d1/take-back',
    'PUT /api/admin/document-dispatches/claims/c1/d1/access-code',
  ],
  accountFiles: [
    'POST /api/admin/account-files/claims/c1',
    'POST /api/admin/account-files/claims/c1/d1/withdraw',
  ],
  clientDetails: [`PUT ${CLAIM}/client-details`],
  identity: ['', '/preview', '/k1/papers'].map(
    (p) => `POST /api/admin/identity-corrections/claims/c1${p}`
  ),
  documentSigning: ['ask', 'scan'].map(
    (a) => `POST /api/admin/document-signing/claims/c1/${a}`
  ),
  clarification: [
    ...['start', 'excerpt', 'send', 'files', 'answered', 'review/i1'].map(
      (a) => `POST /api/admin/clarifications/claims/c1/${a}`
    ),
    ...['return', 'approve', 'cancel'].map(
      (a) => `POST /api/admin/clarifications/claims/c1/${a}`
    ),
    ...['record', 'intervals/i1', 'periods/p1', 'questions'].map(
      (a) => `PUT /api/admin/clarifications/claims/c1/${a}`
    ),
    'DELETE /api/admin/clarifications/claims/c1/files/f1',
  ],
  packData: [
    `PUT ${CLAIM}/drv-pack-data`,
    `POST ${CLAIM}/abmeldung`,
    'PUT /api/admin/survivor-pack/claims/c1',
  ],
  manualApplication: ['POST /api/admin/manual-applications/claims/c1'],
  v0901: [`PUT ${CLAIM}/v0901-answers`],
  directSubmission: [
    'POST /api/admin/direct-submission/claims/c1/generate',
    'POST /api/admin/direct-submission/claims/c1/release',
    'POST /api/admin/direct-submission/claims/c1/release/withdraw',
    'POST /api/admin/direct-submission/claims/c1/dispatch',
    'POST /api/admin/direct-submission/claims/c1/payment-confirmed',
    'PUT /api/admin/direct-submission/claims/c1/benefit',
    `POST ${CLAIM}/documents`,
    `DELETE ${CLAIM}/documents/d1`,
  ],
  surcharge: [`PUT ${PAYOUT}/claims/c1/deregistration-surcharge`],
  payoutHold: [`PUT ${PAYOUT}/claims/c1/hold`],
  payoutDecision: [
    `PUT ${PAYOUT}/claims/c1/decision-direct`,
    `POST ${PAYOUT}/claims/c1/decision/d1/publish`,
    `POST ${PAYOUT}/claims/c1/decision/d1/reject-upload`,
    `PATCH ${PAYOUT}/claims/c1/decision/d1`,
  ],
  payoutInvoices: [
    'POST /api/admin/payouts/invoices/i1/retry',
    'POST /api/admin/payouts/invoices/i1/cancel',
  ],
  payoutRelease: [
    `POST ${PAYOUT}/releases/r1/invoice`,
    `POST ${PAYOUT}/releases/r1/match`,
    `POST ${PAYOUT}/releases/r1/invite-anyway`,
    `POST ${PAYOUT}/releases/r1/clear-review`,
    `POST ${PAYOUT}/releases/r1/clear-destination`,
    `POST ${PAYOUT}/releases/r1/cancel`,
    'PUT /api/admin/payouts/releases/r1/priority',
    'POST /api/admin/payouts/releases/r1/transfer-plan',
    `PUT ${RELEASE}/delay`,
    `POST ${RELEASE}/returned`,
    `POST ${RELEASE}/returned/check`,
    `POST ${RELEASE}/returned/authorise`,
    `POST ${RELEASE}/returned/close`,
    `POST ${RELEASE}/refund-confirmation`,
  ],
  payoutTransfer: [
    `POST ${RELEASE}/onward`,
    `POST ${RELEASE}/onward-returned`,
    `PUT ${RELEASE}/arrival`,
    `POST ${RELEASE}/summary`,
    `POST ${RELEASE}/summary/withdraw`,
    `POST ${RELEASE}/confirmations`,
    `POST ${RELEASE}/confirmations/x1/publish`,
    `POST ${RELEASE}/confirmations/x1/withdraw`,
  ],
  notes: [`POST ${CLAIM}/notes`],
  staffTasks: [
    'POST /api/admin/staff-tasks',
    ...[
      'assign',
      'due-date',
      'hard-deadline',
      'priority',
      'edit',
      'close',
      'reopen',
    ].map((a) => `POST /api/admin/staff-tasks/t1/${a}`),
  ],
  internalReviews: [
    'POST /api/admin/internal-reviews/claims/c1/requests',
    'POST /api/admin/internal-reviews/claims/c1/decisions',
    'POST /api/admin/internal-reviews/r1/answer',
    'POST /api/admin/internal-reviews/r1/corrections',
  ],
  privacyRequests: [
    'POST /api/admin/privacy/requests',
    'POST /api/admin/privacy/requests/r1/notes',
  ],
  clientEmails: [
    `POST ${UPDATES}/claims/c1/messages`,
    `POST ${UPDATES}/claims/c1/promise-settled`,
    `PATCH ${UPDATES}/tasks/t1`,
    `POST ${UPDATES}/tasks/t1/confirm-dates`,
    `POST ${UPDATES}/tasks/t1/send`,
    `POST ${UPDATES}/tasks/t1/complete`,
    `POST ${UPDATES}/tasks/t1/discard`,
  ],
  contactPause: [
    `PUT ${PAYOUT}/claims/c1/contact-pause`,
    `PUT ${PAYOUT}/claims/c1/review-opt-out`,
    'PUT /api/admin/contact-history/claims/c1/opt-out',
  ],
  paymentReceipt: [`POST ${RELEASE}/receipt`, `POST ${RELEASE}/follow-up`],
  payoutTasks: [`POST ${PAYOUT}/tasks/t1/resolve`],
  clientReports: [`POST ${PAYOUT}/customer-inputs/x1/resolve`],
  clientFiles: [
    'POST /api/admin/claims/c1/drv-letters',
    'POST /api/admin/claims/c1/client-files/f1/reviewed',
  ],
  viewAsCustomer: ['POST /api/admin/customer-views/claims/c1'],
};

const controls = Object.keys(CLAIM_CONTROLS) as ClaimControl[];
const closed = { access: null };
const restored = { access: { at: '2026-12-30', by: null, reason: 'x' } };

describe('controls on a closed case', () => {
  it('blocks for a case manager exactly what the guard refuses', () => {
    expect(Object.keys(REQUESTS).sort()).toEqual([...controls].sort());
    for (const control of controls)
      for (const request of REQUESTS[control]) {
        const [method, path] = request.split(' ');
        expect([
          request,
          closedCaseBlock(control, closed, false) === null,
        ]).toEqual([request, changeAllowedOnClosedCase(method, path)]);
      }
  });

  it('the admin site asks only for blocked controls the rule knows, and for each of them', () => {
    const admin = join(__dirname, '../../../../apps/admin');
    const source = ['app', 'components']
      .flatMap((dir) =>
        readdirSync(join(admin, dir), { recursive: true }).map((file) =>
          join(admin, dir, String(file))
        )
      )
      .filter((file) => file.endsWith('.tsx'))
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');
    const locks = [...source.matchAll(/<ClosedCaseLock\b[^>]*/g)];
    const calls = [...source.matchAll(/\bclosedCaseBlock\(\s*([^,)]+)/g)];
    const names = [
      // A name that is not written out would escape this test.
      ...locks.map(([tag]) => /\bcontrol="(\w+)"/.exec(tag)?.[1] ?? tag),
      ...calls
        .map(([, arg]) => arg.trim())
        // ClosedCaseLock passes its own prop on.
        .filter((arg) => arg !== 'control')
        .map((arg) => /^'(\w+)'$/.exec(arg)?.[1] ?? arg),
    ];
    expect([...new Set(names)].sort()).toEqual(
      controls.filter((control) => !CLAIM_CONTROLS[control]).sort()
    );
  });

  it('blocks a name the rule does not know', () => {
    for (const name of ['payoutTransfers', 'toString', ''])
      expect(closedCaseBlock(name as ClaimControl, closed, false)).toBe(
        CLOSED_CASE_REASON
      );
  });

  it('says why, and leaves notes and tasks open', () => {
    expect(closedCaseBlock('status', closed, false)).toBe(CLOSED_CASE_REASON);
    expect(closedCaseBlock('notes', closed, false)).toBeNull();
    expect(closedCaseBlock('staffTasks', closed, false)).toBeNull();
  });

  it('blocks nothing for a manager, with restored access or on an open case', () => {
    for (const control of controls) {
      expect(closedCaseBlock(control, closed, true)).toBeNull();
      expect(closedCaseBlock(control, restored, false)).toBeNull();
      expect(closedCaseBlock(control, null, false)).toBeNull();
      expect(closedCaseBlock(control, undefined, false)).toBeNull();
    }
  });
});

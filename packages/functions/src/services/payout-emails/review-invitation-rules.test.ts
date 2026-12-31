/** When the GPR review invitation is due, and what it says (ch. 09). */
import { describe, expect, it } from 'vitest';
import {
  reviewInvitationDue,
  type ReviewCase,
  type ReviewRelease,
} from './review-invitation-rules';
import {
  REVIEW_OPENINGS,
  REVIEW_OPT_OUT_LINK,
  reviewInvitationEmail,
} from './review-invitation-text';
import { reviewInvitationSettingSchema } from '../ops-settings';
import { reviewInvitationText } from '../../../../../apps/admin/lib/review-invitation-text';
import type { ReviewInvitationView } from '../../../../../apps/admin/lib/after-payout-api';

const release = (over: Partial<ReviewRelease> = {}): ReviewRelease => ({
  id: 'r1',
  dispatchedOn: '2027-01-05',
  receiptStatus: null,
  receiptStatusOn: null,
  expectedArrival: null,
  completedOn: null,
  held: false,
  thanked: false,
  ...over,
});
const at = (
  today: string,
  r: Partial<ReviewRelease> | ReviewRelease[] = {},
  over: Partial<ReviewCase> = {}
) =>
  reviewInvitationDue({
    today,
    startsOn: '2027-01-01',
    releases: Array.isArray(r) ? r : [release(r)],
    invited: false,
    optedOut: false,
    privacy: false,
    contactPaused: false,
    ended: false,
    payoutHold: false,
    disputeOpen: false,
    paymentProblem: false,
    ...over,
  });
const confirmed = {
  receiptStatus: 'confirmed' as const,
  receiptStatusOn: '2027-01-07',
};

describe('review invitation: when', () => {
  it('confirmed: at once, also before the expected day', () => {
    expect(
      at('2027-01-07', { ...confirmed, expectedArrival: '2027-01-12' })
    ).toEqual({
      due: true,
      releaseId: 'r1',
      on: '2027-01-07',
      opening: 'confirmed',
    });
  });
  it('an arrival date from staff: on that day, not before', () => {
    const r = { expectedArrival: '2027-01-12' };
    expect(at('2027-01-11', r)).toEqual({
      due: false,
      block: 'not_due',
      dueOn: '2027-01-12',
    });
    expect(at('2027-01-12', r)).toMatchObject({
      due: true,
      opening: 'unconfirmed',
    });
  });
  it('no date: when it completes without an answer', () => {
    expect(at('2027-01-18')).toMatchObject({ due: false, block: 'not_due' });
    expect(at('2027-01-19', { completedOn: '2027-01-19' })).toMatchObject({
      due: true,
      opening: 'unconfirmed',
    });
  });
  it('never while part of the money or the dispatch is missing', () => {
    expect(
      at('2027-02-01', { dispatchedOn: null, expectedArrival: '2027-01-12' })
    ).toMatchObject({ block: 'not_due' });
  });
  it('never for a payout from before the start date', () => {
    const old = { completedOn: '2026-12-30' };
    expect(at('2027-01-19', old)).toMatchObject({ block: 'before_start' });
    // Not even when the client confirms it later.
    expect(at('2027-01-19', { ...old, ...confirmed })).toMatchObject({
      block: 'before_start',
    });
    // Nor when it was sent before and only answered after it.
    expect(
      at('2027-01-19', { ...confirmed, dispatchedOn: '2026-12-31' })
    ).toMatchObject({ block: 'before_start' });
    expect(
      at('2027-01-19', [
        release({ id: 'r0', dispatchedOn: '2026-12-01' }),
        release(confirmed),
      ])
    ).toMatchObject({ block: 'before_start' });
    expect(at('2027-01-19', confirmed, { startsOn: null })).toMatchObject({
      block: 'off',
    });
  });
  it.each([
    ['invited', { invited: true }],
    ['opted_out', { optedOut: true }],
    ['privacy', { privacy: true }],
    ['ended', { ended: true }],
    ['dispute', { disputeOpen: true }],
    ['payment_problem', { payoutHold: true }],
    ['payment_problem', { paymentProblem: true }],
    ['contact_paused', { contactPaused: true }],
  ] as const)('not while %s', (block, over) => {
    expect(at('2027-01-19', confirmed, over)).toMatchObject({
      due: false,
      block,
    });
  });
  it('not after a thank-you without it; another payout still can', () => {
    const thanked = release({ ...confirmed, thanked: true });
    expect(at('2027-01-19', [thanked])).toMatchObject({ block: 'thanked' });
    expect(
      at('2027-01-19', [thanked, release({ id: 'r2', ...confirmed })])
    ).toMatchObject({ due: true, releaseId: 'r2' });
  });
  it('waits for a held or missing payment of the claim, then goes out', () => {
    const second = release({ id: 'r2', held: true, dispatchedOn: null });
    const first = release(confirmed);
    expect(at('2027-01-19', [first, second])).toMatchObject({
      block: 'payment_problem',
    });
    expect(at('2027-01-19', { receiptStatus: 'not_received' })).toMatchObject({
      block: 'payment_problem',
    });
    expect(at('2027-03-01', [first, { ...second, held: false }])).toMatchObject(
      { due: true, releaseId: 'r1' }
    );
  });
});

describe('review invitation: what', () => {
  const mail = (over = {}) =>
    reviewInvitationEmail({
      firstName: 'Asha',
      opening: 'confirmed',
      destination: 'google',
      url: 'https://g.page/r/sample/review',
      trustpilot: true,
      optOutUrl: 'https://example.com/no-review-requests#t',
      ...over,
    });
  it('one opening and one button', () => {
    const texts = (m: ReturnType<typeof mail>) =>
      m.blocks.flatMap((b) => (b.kind === 'p' ? [b.text] : []));
    expect(texts(mail())).toContain(REVIEW_OPENINGS.confirmed);
    expect(texts(mail())).not.toContain(REVIEW_OPENINGS.unconfirmed);
    expect(texts(mail({ opening: 'unconfirmed' }))).toContain(
      REVIEW_OPENINGS.unconfirmed
    );
    const buttons = (m: ReturnType<typeof mail>) =>
      m.blocks.filter((b) => b.kind === 'button');
    expect(buttons(mail())).toEqual([
      {
        kind: 'button',
        label: 'Share your experience on Google',
        url: 'https://g.page/r/sample/review',
      },
    ]);
    expect(buttons(mail({ destination: 'provenexpert' }))).toMatchObject([
      { label: 'Share your experience on ProvenExpert' },
    ]);
    expect(mail().blocks.at(-1)).toEqual({
      kind: 'link',
      label: REVIEW_OPT_OUT_LINK,
      url: 'https://example.com/no-review-requests#t',
    });
    expect(texts(mail()).join()).toMatch(/Trustpilot/);
    expect(texts(mail({ trustpilot: false })).join()).not.toMatch(/Trustpilot/);
  });
});

describe('review invitation: setting', () => {
  const parse = (v: unknown) => reviewInvitationSettingSchema.safeParse(v);
  it('is off by default and needs the page of the chosen button', () => {
    expect(parse({}).data).toMatchObject({
      startsOn: null,
      destination: 'google',
    });
    const google = 'https://g.page/r/sample/review';
    const proven = 'https://www.provenexpert.com/sample/';
    expect(parse({ startsOn: '2027-01-01' }).success).toBe(false);
    expect(parse({ startsOn: '2027-01-01', googleUrl: google }).success).toBe(
      true
    );
    expect(
      parse({
        startsOn: '2027-01-01',
        destination: 'provenexpert',
        googleUrl: google,
      }).success
    ).toBe(false);
    // Google's button never leads to ProvenExpert, nor to http.
    expect(parse({ googleUrl: proven }).success).toBe(false);
    expect(parse({ provenExpertUrl: google }).success).toBe(false);
    expect(parse({ googleUrl: 'http://g.page/r/x' }).success).toBe(false);
    expect(parse({ googleUrl: 'https://google.evil.example/x' }).success).toBe(
      false
    );
  });
});

describe('review invitation: what staff read', () => {
  const text = (over: Partial<ReviewInvitationView>) =>
    reviewInvitationText(
      {
        state: 'none',
        sentAt: null,
        destination: null,
        block: null,
        dueOn: null,
        optOut: null,
        ...over,
      },
      (d) => d
    );
  it('says "sent" for a sent one only', () => {
    expect(
      text({ state: 'sent', sentAt: '2027-01-07 10:00', destination: 'google' })
    ).toBe('Invitation sent 2027-01-07 10:00 (Google)');
    for (const v of [
      { state: 'sending' },
      { state: 'failed' },
      { state: 'due' },
      { block: 'off' },
      { block: 'opted_out' },
      { block: 'not_due', dueOn: '2027-01-12' },
    ] as Partial<ReviewInvitationView>[])
      expect(text(v)).not.toMatch(/^Invitation sent/);
    expect(text({ block: 'not_due', dueOn: '2027-01-12' })).toBe(
      'Planned for 2027-01-12'
    );
  });
});

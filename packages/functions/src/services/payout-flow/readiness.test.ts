import { describe, expect, it } from 'vitest';
import {
  amountsMatch,
  autoMatchTarget,
  readinessGap,
  readinessGated,
  releaseOpenToClient,
} from './readiness';
import { payoutEmail } from '../payout-emails/templates';

const published = new Date('2026-12-01T10:00:00Z');
const decision = (over = {}) => ({
  id: 'd1',
  refundAmountEur: '4250.00' as string | null,
  publishedAt: published as Date | null,
  ...over,
});
const release = (over = {}) => ({
  id: 'r1',
  status: 'open',
  amountReceivedEur: '4250.00',
  decisionId: null as string | null,
  matchedAt: null as Date | null,
  ...over,
});

describe('payout readiness (spec v1.5 §A)', () => {
  it('gates GPR, not CompanyPension', () => {
    expect(readinessGated({ caseType: 'drv_refund' })).toBe(true);
    expect(readinessGated({ caseType: null })).toBe(true);
    expect(readinessGated({ caseType: 'bav_cashout' })).toBe(false);
  });

  it('does not gate the direct route: the DRV pays the client', () => {
    expect(
      readinessGated({ caseType: 'drv_refund', handlingRoute: 'direct' })
    ).toBe(false);
    expect(
      readinessGated({ caseType: 'drv_refund', handlingRoute: 'law_firm' })
    ).toBe(true);
  });

  it('matches amounts to the cent only', () => {
    expect(amountsMatch('4250.00', '4250')).toBe(true);
    expect(amountsMatch(7499.52, '7499.52')).toBe(true);
    expect(amountsMatch('4250.00', '4249.99')).toBe(false);
    expect(amountsMatch(null, '4250.00')).toBe(false);
  });

  it('auto-matches the one waiting release with the decision amount', () => {
    expect(autoMatchTarget(decision(), [release()])?.id).toBe('r1');
  });

  it('leaves everything ambiguous or different to staff', () => {
    // unpublished decision
    expect(autoMatchTarget(decision({ publishedAt: null }), [release()])).toBe(
      null
    );
    // different amount, or none on the decision
    expect(
      autoMatchTarget(decision(), [release({ amountReceivedEur: '4000.00' })])
    ).toBe(null);
    expect(
      autoMatchTarget(decision({ refundAmountEur: null }), [release()])
    ).toBe(null);
    // two releases waiting
    expect(
      autoMatchTarget(decision(), [release(), release({ id: 'r2' })])
    ).toBe(null);
    // the decision already pays out another release (a further credit)
    expect(
      autoMatchTarget(decision(), [
        release({
          id: 'r0',
          status: 'signed',
          decisionId: 'd1',
          matchedAt: published,
        }),
        release(),
      ])
    ).toBe(null);
  });

  it('ignores cancelled releases', () => {
    expect(
      autoMatchTarget(decision(), [
        release({ id: 'rx', status: 'cancelled' }),
        release(),
      ])?.id
    ).toBe('r1');
  });

  it('opens a gated release to the client only once matched or signed', () => {
    expect(releaseOpenToClient(true, release())).toBe(false);
    expect(releaseOpenToClient(true, release({ matchedAt: published }))).toBe(
      true
    );
    expect(releaseOpenToClient(true, release({ status: 'signed' }))).toBe(true);
    expect(releaseOpenToClient(false, release())).toBe(true);
    expect(releaseOpenToClient(false, release({ status: 'cancelled' }))).toBe(
      false
    );
  });

  it('names the gap for the admin', () => {
    expect(readinessGap(null, release())).toBe('decision_missing');
    expect(readinessGap(decision({ refundAmountEur: null }), release())).toBe(
      'amount_missing'
    );
    expect(
      readinessGap(decision(), release({ amountReceivedEur: '4000.00' }))
    ).toBe('amount_mismatch');
    expect(readinessGap(decision(), release())).toBe(null);
    expect(
      readinessGap(
        decision({ refundAmountEur: null }),
        release({ matchedAt: published })
      )
    ).toBe(null);
  });
});

describe('E1R combined invitation (spec v1.5 copy)', () => {
  const links = {
    review: 'https://example.test/account/payout/review',
    payout: 'https://example.test/account/payout/release',
    decisionUpload: 'https://example.test/account/payout/decision',
    receipt: 'https://example.test/account/payout/receipt',
  };

  it('uses the spec subject and leaves escrow and timing out', () => {
    const e = payoutEmail('E1R', {
      product: 'gpr',
      firstName: 'Anika',
      amountReceived: '€4,250.00',
      links,
    });
    expect(e.subject).toBe('Your refund statement is ready to review');
    const text = JSON.stringify(e.blocks);
    expect(text).toContain(
      'Good news! Your German pension refund has been granted.'
    );
    expect(text).toContain('Review my refund');
    expect(text).not.toMatch(/escrow|working days|arrived/i);
    expect(text).not.toContain('4,250');
  });

  it('E2R reminder: review first, then signature only', () => {
    const open = payoutEmail('E2R', {
      product: 'gpr',
      firstName: 'Anika',
      reviewDeadline: '14 January 2027',
      links,
    });
    expect(open.subject).toBe(
      'Reminder: your refund statement is ready to review'
    );
    expect(JSON.stringify(open.blocks)).toContain('by 14 January 2027');
    const done = payoutEmail('E2R', {
      product: 'gpr',
      firstName: 'Anika',
      reviewDone: true,
      links,
    });
    expect(done.subject).toBe('Reminder: please sign your payment instruction');
    expect(JSON.stringify(done.blocks)).not.toMatch(/escrow/i);
  });
});

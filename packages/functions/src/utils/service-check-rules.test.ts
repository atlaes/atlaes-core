import { describe, expect, it } from 'vitest';
import {
  SCHEMES,
  OUTCOMES,
  checkState,
  clientWords,
  emptyFinding,
  findingMissing,
  historyLine,
  mayWaitForRefund,
  refundNote,
  seenHistoryId,
  withChoice,
} from '../../../../apps/admin/lib/service-check-rules';
import {
  isReview,
  taskTarget,
} from '../../../../apps/admin/lib/staff-home-rules';
import { claimTabOf } from '../../../../apps/admin/lib/claim-tabs';
import {
  CHECK_OUTCOMES,
  CHECK_SCHEMES,
  mayNeedDecision,
} from './service-checks';
import { taskFilters } from './staff-queue';

describe('additional services in the admin', () => {
  it('has the same choices and the same dependency rule as the server', () => {
    expect(Object.keys(SCHEMES).sort()).toEqual([...CHECK_SCHEMES].sort());
    expect(Object.keys(OUTCOMES).sort()).toEqual([...CHECK_OUTCOMES].sort());
    for (const s of CHECK_SCHEMES)
      for (const o of CHECK_OUTCOMES)
        expect(mayWaitForRefund(s, o)).toBe(mayNeedDecision(s, o));
  });

  it('the tick for the refund goes when the pension changes', () => {
    const f = emptyFinding({ scheme: 'company_pension' });
    expect(f.needsDecision).toBe(true);
    expect(withChoice(f, { scheme: 'vbl' }).needsDecision).toBe(false);
    expect(withChoice(f, { outcome: 'inconclusive' }).needsDecision).toBe(
      false
    );
  });

  it('says what is missing before it is sent', () => {
    const f = {
      ...emptyFinding({ scheme: 'company_pension' }),
      heading: 'h',
      body: 'b',
    };
    expect(findingMissing(f)).toBeNull();
    expect(findingMissing({ ...f, needsDecision: false })).toMatch(
      'next action'
    );
    expect(findingMissing({ ...f, scheme: 'unknown' })).toMatch('pension');
    expect(findingMissing({ ...f, body: ' ' })).toMatch('client reads');
  });

  it('warns while the client does not know of the approval', () => {
    const r = { approved: true, told: false, rejected: false };
    expect(refundNote(r)).toMatchObject({ warn: true });
    expect(refundNote({ ...r, told: true })).toMatchObject({ warn: false });
  });

  it('says when the client cannot see it yet', () => {
    expect(clientWords(false).note).toMatch('cannot see this yet');
    expect(clientWords(false).publish).not.toMatch('client');
    expect(clientWords(true)).toMatchObject({
      note: null,
      findings: 'Shown to the client',
    });
  });

  it('state, history and the newest entry of the client', () => {
    expect(
      checkState({
        list: 'waiting',
        work: null,
        outcome: 'indication',
        nextAction: null,
      }).text
    ).toBe('Indication of a pension: waiting');
    expect(
      historyLine({
        action: 'note',
        note: 'x',
        byClient: false,
        by: 'a@example.com',
      })
    ).toBe('Note (a@example.com): x');
    expect(
      seenHistoryId([
        { id: '3', byClient: false },
        { id: '2', byClient: true },
        { id: '1', byClient: true },
      ])
    ).toBe('2');
  });

  it('My Work leads to the same record', () => {
    const t = {
      type: 'additional_service_check',
      source: { type: 'service_check', id: 'c1' },
      claim: { id: 'k1' },
    } as any;
    expect(taskTarget(t, true)?.path).toBe('/additional-services?check=c1');
    expect(isReview(t)).toBe(true);
    expect(claimTabOf('other-refunds', null)).toBe('communication');
  });
});

/** Plain functions of the admin and portal screens for paper originals. */
import { describe, expect, it } from 'vitest';
import type { OriginalsAdminState } from '../../../../apps/admin/lib/paper-originals-api';
import {
  addressLines,
  decisionText,
  flowText,
  hiddenCard,
  mayAsk,
  originalsSummary,
  receiptMailText,
} from '../../../../apps/admin/lib/paper-originals-rules';
import { caseState } from '../../../../apps/admin/lib/portal/case-state';
import { portalError } from '../../../../apps/admin/lib/portal/errors';
import {
  isReceiptDay,
  originalsConfirmed,
  postingWaitsForOriginals,
} from '../../../../apps/admin/lib/portal/originals-texts';
import { ORIGINALS_MISSING } from '../services/paper-originals/state';

const at = (state: 'awaited' | 'incomplete' | 'received') => ({
  state,
  receivedOn: null,
  papers: {
    poa: { state: 'awaited' as const, receivedOn: null },
    payment: { state: 'awaited' as const, receivedOn: null },
  },
});

describe('portal', () => {
  const base = {
    lawFirmRef: 'AZ-1',
    downloadedAt: '2027-02-01',
    packFrozen: true,
  };
  it('names the originals on the card; a stop comes first', () => {
    const label = (c: object) => caseState({ ...base, ...c }).label;
    expect(label({ originals: at('awaited') })).toBe('Originale ausstehend');
    expect(label({ originals: at('incomplete') })).toBe(
      'Originale unvollständig'
    );
    expect(label({ originals: at('awaited'), onHold: true })).toBe(
      'Versand gesperrt'
    );
    expect(label({ originals: at('received') })).toBe('Versand ausstehend');
    expect(label({ originals: null })).toBe('Versand ausstehend');
    expect(label({})).toBe('Versand ausstehend');
  });
  it('opens the posting only with both', () => {
    expect(postingWaitsForOriginals(undefined)).toBe(false);
    expect(postingWaitsForOriginals(null)).toBe(false);
    expect(postingWaitsForOriginals(at('incomplete'))).toBe(true);
    expect(postingWaitsForOriginals(at('received'))).toBe(false);
  });
  it('translates the refusal of the server', () => {
    expect(
      portalError(
        { response: { status: 400, data: { error: ORIGINALS_MISSING } } },
        'x'
      )
    ).toBe(
      'Bitte wenden Sie sich an ATLAES. Der Antrag kann noch nicht versandt werden.'
    );
    expect(originalsConfirmed('2027-02-01')).toBe(
      'Eingang am 01.02.2027 bestätigt'
    );
    expect(
      portalError(
        {
          response: {
            status: 400,
            data: {
              error:
                'Invalid date: the receipt cannot be before the day the case was released to you',
            },
          },
        },
        'x'
      )
    ).toBe('Bitte geben Sie ein gültiges Eingangsdatum ein.');
    expect(isReceiptDay('')).toBe(false);
    expect(isReceiptDay('2999-01-01')).toBe(false);
  });
});

describe('claim page and settings', () => {
  const s: OriginalsAdminState = {
    flow: { active: true, missing: [] },
    need: 'required',
    office: null,
    needed: true,
    decision: null,
    papers: { poa: 'awaited', payment: 'awaited' },
    state: 'awaited',
    receivedOn: null,
    problemNote: null,
    askedAt: null,
    askAgain: false,
    receiptMail: { status: null, sentAt: null, stuck: false },
    posted: false,
    reference: 'AB12CD34',
    history: [],
  };
  it('says what comes next', () => {
    expect(originalsSummary(s).text).toMatch(/not been asked/);
    expect(
      originalsSummary({
        ...s,
        state: 'incomplete',
        papers: { poa: 'received', payment: 'problem' },
      }).tone
    ).toBe('bad');
    expect(
      originalsSummary({ ...s, needed: false, need: 'check' }).text
    ).toMatch(/Check the office/);
    expect(mayAsk(s)).toBe(true);
    expect(mayAsk({ ...s, state: 'received' })).toBe(false);
    expect(mayAsk({ ...s, posted: true })).toBe(false);
  });
  it('says that a decision no longer counts, and why', () => {
    const decision = {
      source: 'staff' as const,
      reason: 'x',
      at: '2027-02-01',
      lapsed: ['pension office'],
    };
    expect(decisionText({ ...s, decision })).toContain('pension office');
    expect(decisionText(s)).toBeNull();
    const check = { ...s, needed: false, need: 'check' as const };
    expect(originalsSummary({ ...check, decision }).text).toMatch(/Check/);
    expect(
      originalsSummary({ ...check, decision: { ...decision, lapsed: [] } }).text
    ).toBe('No paper originals needed');
  });
  it('never hides an e-mail that did not go out', () => {
    const mail = (status: string | null, stuck = false) =>
      receiptMailText({ ...s, receiptMail: { status, sentAt: null, stuck } });
    expect(mail(null)).toBeNull();
    expect(mail('sent')).toBeNull();
    expect(mail('failed')).toMatch(/tried again/);
    expect(mail('sending', true)).toMatch(/Check whether/);
  });
  it('shows nothing while the flow is off', () => {
    const flow = { active: false, missing: ['address' as const] };
    expect(hiddenCard({ ...s, flow, needed: false })).toBe(true);
    expect(hiddenCard(s)).toBe(false);
    expect(flowText(flow)).toMatch(/^Off: no client is asked/);
  });
  it('reads the address line by line', () => {
    expect(addressLines(' A \n\nB\n')).toEqual(['A', 'B']);
  });
});

/** Plain functions of the admin and portal screens for paper originals. */
import { describe, expect, it } from 'vitest';
import type { OriginalsAdminState } from '../../../../apps/admin/lib/paper-originals-api';
import {
  addressLines,
  decisionText,
  flowText,
  hiddenCard,
  mayAsk,
  nextDecision,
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
import { SIGN_AGAIN } from '../services/paper-originals/exits';
import {
  ORIGINALS_MISSING,
  PACK_OUT_OF_DATE,
} from '../services/paper-originals/state';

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
                'Invalid date: the receipt cannot be before the day of the order',
            },
          },
        },
        'x'
      )
    ).toBe('Bitte geben Sie ein gültiges Eingangsdatum ein.');
    const german = (error: string) =>
      portalError({ response: { status: 400, data: { error } } }, 'x');
    for (const kind of ['download', 'event'])
      expect(german(`Invalid ${kind}: ${SIGN_AGAIN}`)).toBe(
        'Bitte wenden Sie sich an ATLAES. Der Antrag kann noch nicht versandt werden.'
      );
    expect(german(PACK_OUT_OF_DATE)).toBe(
      'Bitte laden Sie zuerst die aktuellen Antragsunterlagen herunter.'
    );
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
    holdsRelease: false,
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
  it('agrees with a release that is refused for want of originals', () => {
    const held = { ...s, needed: false, holdsRelease: true };
    for (const active of [true, false]) {
      const at = { ...held, flow: { active, missing: [] } };
      expect(hiddenCard(at)).toBe(false);
      expect(originalsSummary(at)).toMatchObject({
        tone: 'bad',
        text: expect.stringMatching(/Oldenburg-Bremen needs paper originals/),
      });
    }
  });
  it('offers no "not needed" for an office that always needs them', () => {
    const staff = {
      source: 'staff' as const,
      needed: true,
      reason: null,
      at: '',
      lapsed: [] as string[],
    };
    expect(nextDecision({ ...s, needed: false })).toBe(true);
    expect(nextDecision(s)).toBe(true);
    expect(nextDecision({ ...s, decision: staff })).toBeNull();
    expect(
      nextDecision({ ...s, decision: { ...staff, lapsed: ['nationality'] } })
    ).toBe(true);
    expect(nextDecision({ ...s, need: 'check' })).toBe(false);
    expect(nextDecision({ ...s, need: 'check', needed: false })).toBe(true);
    expect(nextDecision({ ...s, posted: true })).toBeNull();
    const off = { active: false, missing: [] };
    expect(nextDecision({ ...s, needed: false, flow: off })).toBeNull();
  });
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
      needed: false,
      reason: 'x',
      at: '2027-02-01',
      lapsed: ['pension office'],
    };
    expect(decisionText({ ...s, decision })).toContain('pension office');
    expect(decisionText({ ...s, decision })).toContain('The rule applies');
    expect(
      decisionText({ ...s, decision: { ...decision, needed: true } })
    ).toContain('stay needed until');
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
    expect(mail('failed')).toMatch(/waits until both/);
    expect(
      receiptMailText({
        ...s,
        state: 'received',
        receiptMail: { status: 'failed', sentAt: null, stuck: false },
      })
    ).toMatch(/tried again every day/);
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

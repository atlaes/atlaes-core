import { describe, expect, it } from 'vitest';
import {
  NOT_LISTED,
  entryTitle,
  optionalEmailText,
  permissionText,
} from '../../../../../apps/admin/lib/contact-history-rules';

const date = (iso: string) => iso.slice(0, 10);

describe('what staff read in the contact history', () => {
  it('names the entries', () => {
    expect(
      entryTitle({ kind: 'payout', code: 'E3' }, { E3: 'payout queued' })
    ).toBe('Payout e-mail: payout queued');
    expect(entryTitle({ kind: 'reminder', code: 'application_first' })).toBe(
      'First reminder: unfinished application'
    );
    // A new code of another service still has a name.
    expect(entryTitle({ kind: 'reminder', code: 'something_new' })).toBe(
      'Reminder'
    );
  });
  it('names requests, the end of a claim and what is missing', () => {
    expect(entryTitle({ kind: 'request', code: 'request_opened' })).toBe(
      'Request to the client'
    );
    expect(entryTitle({ kind: 'ended', code: 'contract_withdrawal' })).toBe(
      'Withdrew from the contract'
    );
    for (const missing of ['sign-in links', 'payout notices', 'identity step'])
      expect(NOT_LISTED).toContain(missing);
  });
  it('says where an opt-out was recorded', () => {
    expect(
      permissionText(
        { state: 'not_given', from: null, byStaff: false, since: null },
        date
      )
    ).toContain('gets no optional e-mails');
    expect(
      permissionText(
        {
          state: 'opted_out',
          from: 'review',
          byStaff: false,
          since: '2027-01-04T10:00:00Z',
        },
        date
      )
    ).toBe(
      'None since 2027-01-04: the client asked for no review requests, which counts here too.'
    );
  });
  it('shows the new day with its reason, and what it waits for', () => {
    const tax = {
      id: 'x',
      kind: 'income_tax',
      status: 'planned' as const,
      dueOn: '2027-01-17',
      plannedOn: '2027-01-22',
      movedReason: 'spacing' as const,
      cancelReason: null,
      sentAt: null,
    };
    expect(optionalEmailText(tax, null, date)).toBe(
      'Scheduled for 2027-01-22 · Originally due 2027-01-17 · Moved automatically: seven days between optional e-mails'
    );
    expect(optionalEmailText(tax, 'not_given', date)).toContain(
      'Waiting: the client has not allowed optional e-mails'
    );
    expect(
      optionalEmailText({ ...tax, status: 'sending' }, null, date)
    ).toContain('Not certain');
  });
});

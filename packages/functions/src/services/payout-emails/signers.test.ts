import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PAYOUT_SIGNER,
  payoutSignerSettingSchema,
  summitFxStallSettingSchema,
} from '../ops-settings';
import { assignedManager, senderIdentity } from './signers';

describe('signature of payout e-mails', () => {
  it('signs GPR with the first name and keeps the role', () => {
    const s = senderIdentity('gpr', 'Johannes Kühn', DEFAULT_PAYOUT_SIGNER);
    expect(s.fromName).toBe('Johannes | Germany Pension Refund');
    expect(s.signer.name).toBe('Johannes');
    expect(s.signer.role).toBe('Senior Case Manager');
    expect(s.hasManager).toBe(true);
  });

  it('falls back to the team name', () => {
    const s = senderIdentity('gpr', null, DEFAULT_PAYOUT_SIGNER);
    expect(s.fromName).toBe('Germany Pension Refund Team');
    expect(s.signer.name).toBe('Germany Pension Refund Team');
    expect(s.hasManager).toBe(false);
  });

  it('follows the setting', () => {
    const full = payoutSignerSettingSchema.parse({ signWith: 'full_name' });
    expect(senderIdentity('gpr', 'Julia Kim', full).signer.name).toBe(
      'Julia Kim'
    );
    const team = payoutSignerSettingSchema.parse({
      signWith: 'team',
      teamName: 'Refund Desk',
    });
    const s = senderIdentity('gpr', 'Julia Kim', team);
    expect(s.signer.name).toBe('Refund Desk');
    expect(s.fromName).toBe('Refund Desk');
    expect(s.hasManager).toBe(false);
  });

  it('leaves CompanyPension as it was', () => {
    expect(senderIdentity('bav', 'Julia Kim').signer.name).toBe('Julia Kim');
  });

  it('does not take the column default for an assignment', () => {
    expect(assignedManager('Trixie', null)).toBeNull();
    expect(assignedManager('Trixie', 'trixie@example.com')).toBe('Trixie');
    expect(assignedManager('Julia Kim', null)).toBe('Julia Kim');
    expect(assignedManager(' ', null)).toBeNull();
  });

  it('checks the values', () => {
    expect(payoutSignerSettingSchema.safeParse({ teamName: ' ' }).success).toBe(
      false
    );
    expect(summitFxStallSettingSchema.parse({}).workingDays).toBe(2);
    expect(
      summitFxStallSettingSchema.safeParse({ workingDays: 0 }).success
    ).toBe(false);
  });
});

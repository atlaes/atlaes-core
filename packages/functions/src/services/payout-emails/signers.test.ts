import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PAYOUT_SIGNER,
  payoutSignerSettingSchema,
  summitFxStallSettingSchema,
} from '../ops-settings';
import { senderIdentity } from './signers';

describe('signature of payout e-mails', () => {
  it('signs GPR as the team, whoever the case is assigned to', () => {
    for (const manager of ['Johannes Kühn', 'Trixie', null]) {
      const s = senderIdentity('gpr', manager, DEFAULT_PAYOUT_SIGNER);
      expect(s.fromName).toBe('Germany Pension Refund');
      expect(s.signer.name).toBe('Germany Pension Refund Team');
      expect(s.signer.role).toBe('');
      expect(s.signer.headshotUrl).toBeUndefined();
      expect(s.hasManager).toBe(false);
    }
  });

  it('follows the setting', () => {
    const names = payoutSignerSettingSchema.parse({
      senderName: 'GPR',
      teamName: 'Refund Desk',
    });
    const s = senderIdentity('gpr', 'Julia Kim', names);
    expect(s.fromName).toBe('GPR');
    expect(s.signer.name).toBe('Refund Desk');
  });

  it('ignores a first-name choice saved before', () => {
    const old = payoutSignerSettingSchema.parse({
      signWith: 'first_name',
      teamName: 'Germany Pension Refund Team',
    });
    expect(old).toEqual(DEFAULT_PAYOUT_SIGNER);
    expect(old.caseTeamName).toBe('Your Case Management Team');
  });

  it('leaves CompanyPension as it was', () => {
    const s = senderIdentity('bav', 'Julia Kim');
    expect(s.signer.name).toBe('Julia Kim');
    expect(s.fromName).toMatch(/^Julia \| /);
    expect(s.hasManager).toBe(true);
  });

  it('checks the values', () => {
    for (const key of ['senderName', 'teamName', 'caseTeamName']) {
      expect(payoutSignerSettingSchema.safeParse({ [key]: ' ' }).success).toBe(
        false
      );
    }
    expect(summitFxStallSettingSchema.parse({}).workingDays).toBe(2);
    expect(
      summitFxStallSettingSchema.safeParse({ workingDays: 0 }).success
    ).toBe(false);
  });
});

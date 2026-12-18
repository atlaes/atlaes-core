import { describe, expect, it } from 'vitest';
import type { PayoutAccount } from '@/lib/payout-api';
import { RELEASE_FIGMA, releaseBankHint } from './copy';

const empty: PayoutAccount = {
  accountHolder: 'Joseph Okafor',
  bank: '',
  country: '',
  currency: '',
  iban: null,
  bic: null,
  accountNumber: null,
  routingLabel: null,
  routingValue: null,
};

describe('releaseBankHint', () => {
  it('says pre-filled when the intake has an account', () => {
    const prefill = { ...empty, iban: 'DE00 0000 0000 0000 0000 00' };
    expect(releaseBankHint({ account: null, prefill })).toBe(
      RELEASE_FIGMA.bankHint
    );
  });

  it('says pre-filled when the client already confirmed an account', () => {
    expect(
      releaseBankHint({
        account: { ...empty, accountNumber: '000000' },
        prefill: empty,
        bankDetailsDeferred: true,
      })
    ).toBe(RELEASE_FIGMA.bankHint);
  });

  it('says the client chose to add them later', () => {
    expect(
      releaseBankHint({
        account: null,
        prefill: empty,
        bankDetailsDeferred: true,
      })
    ).toBe('You chose to add these later');
  });

  it('does not claim a pre-fill when there is nothing to pre-fill', () => {
    expect(releaseBankHint({ account: null, prefill: empty })).toBe(
      RELEASE_FIGMA.bankHintEmpty
    );
  });
});

import { describe, expect, it } from 'vitest';
import { money, rateText, tierText } from './copy';
import { currencyFrom } from './DestinationForm';
import { methodTitle } from './PayoutMethod';

describe('payout method screens (spec v1.5, screen 3)', () => {
  it('reads a currency from a code, a listed entry or its name', () => {
    expect(currencyFrom('inr')).toBe('INR');
    expect(currencyFrom('AUD · Australian Dollar')).toBe('AUD');
    expect(currencyFrom('australian dollar')).toBe('AUD');
    expect(currencyFrom('AUDX')).toBeNull();
    expect(currencyFrom('')).toBeNull();
  });

  it('names the methods by what the client receives', () => {
    const india = { country: 'IN', currency: 'INR' };
    expect(methodTitle('B', india)).toBe(
      'Receive my refund in Indian rupees (INR)'
    );
    expect(methodTitle('C', india)).toBe('Let my bank handle the conversion');
    expect(methodTitle('C', { country: 'IN', currency: 'EUR' })).toBe(
      'Send euros to my bank account'
    );
    expect(methodTitle('A', india)).toBe('Receive my refund in euros (SEPA)');
  });

  it('shows amounts and rates in the payout currency', () => {
    expect(money(374030.48, 'INR')).toBe('₹374,030.48');
    expect(money(612345, 'JPY')).toBe('JP¥612,345');
    expect(rateText(97.515, 'INR')).toBe('€1 = 97.5150 INR');
    expect(tierText({ tier: 0.01 })).toBe('1.0%');
  });
});

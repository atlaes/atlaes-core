/** The client e-mails come first; the invoice check uses what is left. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { order, emails, sweep } = vi.hoisted(() => ({
  order: [] as string[],
  emails: vi.fn(),
  sweep: vi.fn(),
}));
// Mocked whole: loading the real services here would leave them cached for
// other test files, which mock what these import.
vi.mock('./services/payout-emails', () => ({
  PayoutEmailService: { runDaily: emails },
}));
vi.mock('./services/payout-flow', () => ({
  PayoutFlowService: { sweepMissingInvoices: sweep },
}));

import { handler } from './payout-emails-cron.handler';

beforeEach(() => {
  order.length = 0;
  emails.mockReset().mockImplementation(async () => {
    order.push('e-mails');
    return {};
  });
  sweep.mockReset().mockImplementation(async () => {
    order.push('invoices');
    return { found: 0, missing: 0, skipped: 0 };
  });
});

describe('daily payout job', () => {
  it('sends the e-mails first and passes on the time that is left', async () => {
    const res = await handler({}, { getRemainingTimeInMillis: () => 4321 });
    expect(res.statusCode).toBe(200);
    expect(order).toEqual(['e-mails', 'invoices']);
    expect(sweep.mock.calls[0][0].timeLeftMs()).toBe(4321);
  });

  it('one failing does not stop the other', async () => {
    emails.mockRejectedValueOnce(new Error('down'));
    expect((await handler({})).statusCode).toBe(500);
    expect(order).toEqual(['invoices']);
    sweep.mockRejectedValueOnce(new Error('down'));
    expect((await handler({})).statusCode).toBe(200);
  });
});

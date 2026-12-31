import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();
vi.mock('./api', () => ({ default: { get } }));

describe('the field for a friend’s code on the public forms', () => {
  beforeEach(() => {
    vi.resetModules();
    get.mockReset();
  });
  const ask = async () =>
    (await import('./friend-referral-api')).friendCodesOpen();

  it('is shown only when the server says the programme is on', async () => {
    get.mockResolvedValue({ data: { open: true } });
    expect(await ask()).toBe(true);
    expect(get.mock.calls[0][0]).toBe('/friend-referrals');
  });
  it('is hidden while it is off, for an odd answer and without one', async () => {
    for (const data of [{ open: false }, {}, null]) {
      vi.resetModules();
      get.mockResolvedValue({ data });
      expect(await ask()).toBe(false);
    }
    vi.resetModules();
    get.mockRejectedValue(new Error('offline'));
    expect(await ask()).toBe(false);
  });
});

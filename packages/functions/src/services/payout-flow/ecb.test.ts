import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearEcbCache,
  ecbPublishesOn,
  ecbReferenceRate,
  rateIsCurrent,
  refreshEcbRates,
} from './ecb';

const feed = (date: string, usd = 1.1) =>
  new Response(
    `<Cube time='${date}'><Cube currency='USD' rate='${usd}'/></Cube>`
  );
const at = (iso: string) => vi.setSystemTime(new Date(iso));

describe('ECB reference rates', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    clearEcbCache();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearEcbCache();
  });

  it('knows weekends and closing days', () => {
    expect(ecbPublishesOn('2026-12-21')).toBe(true);
    for (const d of [
      '2026-12-19',
      '2026-12-20',
      '2026-12-25',
      '2027-01-01',
      '2027-03-26', // Good Friday
      '2027-03-29', // Easter Monday
    ])
      expect(ecbPublishesOn(d), d).toBe(false);
  });

  it('Friday’s rate is the current one until Monday’s is due', () => {
    const now = (s: string) => new Date(s);
    expect(rateIsCurrent('2026-12-18', now('2026-12-20T12:00:00Z'))).toBe(true);
    expect(rateIsCurrent('2026-12-18', now('2026-12-21T09:00:00Z'))).toBe(true);
    expect(rateIsCurrent('2026-12-18', now('2026-12-21T18:00:00Z'))).toBe(
      false
    );
    // Christmas Eve's rate carries over the holidays and the weekend.
    expect(rateIsCurrent('2026-12-24', now('2026-12-28T09:00:00Z'))).toBe(true);
    expect(rateIsCurrent('2026-12-22', now('2026-12-21T18:00:00Z'))).toBe(
      false
    );
  });

  it('keeps the rate date and the retrieval time apart', async () => {
    at('2026-12-21T09:00:00Z');
    fetchMock.mockResolvedValue(feed('2026-12-18'));
    expect(await ecbReferenceRate('usd')).toEqual({
      rate: 1.1,
      date: '2026-12-18',
      retrievedAt: '2026-12-21T09:00:00.000Z',
    });
    expect(await ecbReferenceRate('QAR')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refreshes once a newer publication can be out', async () => {
    at('2026-12-21T09:00:00Z');
    fetchMock.mockResolvedValueOnce(feed('2026-12-18'));
    await refreshEcbRates();
    at('2026-12-21T15:30:00Z');
    fetchMock.mockResolvedValueOnce(feed('2026-12-21', 1.2));
    await refreshEcbRates();
    await refreshEcbRates();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((await ecbReferenceRate('USD'))?.rate).toBe(1.2);
  });

  it('shows nothing when the feed is down or the expected rate is missing', async () => {
    at('2026-12-21T09:00:00Z');
    fetchMock.mockRejectedValueOnce(new Error('down'));
    expect(await ecbReferenceRate('USD')).toBeNull();
    at('2026-12-21T09:05:00Z');
    fetchMock.mockResolvedValueOnce(new Response('<html>busy</html>'));
    expect(await ecbReferenceRate('USD')).toBeNull();
    at('2026-12-21T09:10:00Z');
    fetchMock.mockResolvedValueOnce(feed('2026-12-18'));
    expect((await ecbReferenceRate('USD'))?.date).toBe('2026-12-18');
    // The evening publication never arrives.
    at('2026-12-21T18:30:00Z');
    fetchMock.mockResolvedValue(feed('2026-12-18'));
    expect(await ecbReferenceRate('USD')).toBeNull();
  });
});

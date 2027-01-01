import { afterEach, describe, expect, it, vi } from 'vitest';
import data from '@/content/tokens.json';
import { t } from '@/content/tokens';
import { toGerman } from '@/content/tokens-de';

afterEach(() => {
  vi.doUnmock('@/content/tokens.json');
  vi.resetModules();
});

/** The page's copy with some figures of the store replaced. */
async function pageWith(changes: Record<string, string>): Promise<string> {
  const store = structuredClone(data) as {
    tokens: Record<string, { values: Record<string, string> }>;
  };
  for (const [path, value] of Object.entries(changes)) {
    const [id, key] = path.split('.');
    expect(store.tokens[id].values[key], path).toBeDefined();
    store.tokens[id].values[key] = value;
  }
  vi.resetModules();
  vi.doMock('@/content/tokens.json', () => ({ default: store }));
  const page = await import('./content');
  return JSON.stringify([page.HUB_SECTIONS, page.HUB_TRUST]);
}

describe('figures on the German page', () => {
  it('follow the figure store', async () => {
    const text = await pageWith({
      'STAT-2026.ceiling2026': '€1,111',
      'STAT-2026.ceiling2025': '€2,222',
      'M-04.mean': '€33,333.33',
      'M-04.median': '€4,444.44',
      'M-04.calculatedOn': '7 March 2031',
      'M-17.low': '€55',
      'M-17.high': 'over €66,000',
      'M-12.count': '271',
      'M-12.total': '310',
      'M-12.pct': '87.4%',
      'M-12.days': '91',
      'M-19.medianDays': '37',
      'M-20.pct': '96.5%',
      'M-15.ratingExact': '4.77/5',
      'M-16.countFloor': '1,999',
      'M-14.amount': '€29 million',
      'M-14.since': 'May 2021',
    });
    for (const phrase of [
      '(1.111 € im Jahr 2026, 2.222 € im Jahr 2025)',
      'bei 33.333,33 € und der Median bei 4.444,44 € (Stand der Berechnung: 7. März 2031)',
      'von 55 € bis über 66.000 €',
      'unserer 310 zuletzt',
      '271 von 310 (87,4 %) innerhalb von 91 Tagen',
      'einem Median von 37 Tagen; 96,5 % erreichten',
      '4,77/5 auf ProvenExpert aus mehr als 1.999 Bewertungen',
      'mehr als 29 Millionen Euro erstattete Beiträge seit Mai 2021',
    ]) {
      expect(text).toContain(phrase);
    }
  });

  // The German text says these in words, or in the worked example. When one
  // of them changes, change the sentence in content.ts as well.
  it('the words in the text still match the figure store', () => {
    expect(t('TM-01.share')).toBe('more than three quarters');
    expect(t('TM-01.window')).toBe('within three months');
    expect(t('M-20.days')).toBe('180');
    expect(t('STAT-2026.employeeRate')).toBe('9.3%');
  });

  it('refuses a form it cannot write in German', () => {
    expect(() => toGerman('around €11,350')).toThrow();
  });
});

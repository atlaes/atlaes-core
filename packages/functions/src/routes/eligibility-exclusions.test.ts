import { beforeEach, describe, expect, it, vi } from 'vitest';
import router, { EXCLUDED_ACTION } from './eligibility-exclusions';
import { eligibilityExclusionsSettingSchema } from '../services/ops-settings';

// Pure: the ops setting and the DB insert are mocked (vi.mock is hoisted
// above the imports).
//   pnpm vitest run src/routes/eligibility-exclusions.test.ts
const inserted: unknown[] = [];
vi.mock('../utils/db', () => ({
  db: {
    insert: () => ({
      values: async (v: unknown) => {
        inserted.push(v);
      },
    }),
  },
}));
vi.mock('../services/ops-settings', async (orig) => {
  const real = await orig<typeof import('../services/ops-settings')>();
  return {
    ...real,
    OpsSettingsService: {
      eligibilityExclusions: async () => real.DEFAULT_ELIGIBILITY_EXCLUSIONS,
    },
  };
});

const hit = (body: unknown) =>
  router.request('/hit', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  inserted.length = 0;
});

describe('GET /api/eligibility-exclusions', () => {
  it('returns the pairs without the ops notes', async () => {
    const res = await router.request('/');
    expect(res.status).toBe(200);
    const json = (await res.json()) as { rules: unknown };
    expect(json.rules).toEqual([
      { citizenship: 'MA', residence: 'MA' },
      { citizenship: 'TN', residence: 'TN' },
    ]);
  });
});

describe('POST /api/eligibility-exclusions/hit', () => {
  it('counts an excluded check anonymously', async () => {
    const res = await hit({
      citizenship: 'us',
      secondCitizenship: 'ma',
      residence: 'MA',
      flow: '3-step',
    });
    expect(await res.json()).toEqual({ success: true, counted: true });
    expect(inserted).toEqual([
      {
        userId: null,
        action: EXCLUDED_ACTION,
        resource: 'eligibility_check',
        details: {
          ruleCitizenship: 'MA',
          ruleResidence: 'MA',
          citizenship: 'US',
          secondCitizenship: 'MA',
          residence: 'MA',
          flow: '3-step',
        },
      },
    ]);
  });

  it('ignores pairs that are not on the list', async () => {
    const res = await hit({ citizenship: 'MA', residence: 'AE' });
    expect(await res.json()).toEqual({ success: true, counted: false });
    expect(inserted).toEqual([]);
  });

  it('rejects malformed input', async () => {
    expect(
      (await hit({ citizenship: 'Morocco', residence: 'MA' })).status
    ).toBe(400);
    const bad = await router.request('/hit', { method: 'POST', body: '{' });
    expect(bad.status).toBe(400);
  });
});

describe('eligibility_exclusions setting', () => {
  it('normalises codes and rejects duplicates', () => {
    const ok = eligibilityExclusionsSettingSchema.parse({
      rules: [{ citizenship: ' dz', residence: 'DZ' }],
    });
    expect(ok.rules).toEqual([
      { citizenship: 'DZ', residence: 'DZ', note: null },
    ]);
    expect(
      eligibilityExclusionsSettingSchema.safeParse({
        rules: [
          { citizenship: 'MA', residence: 'MA' },
          { citizenship: 'ma', residence: 'ma' },
        ],
      }).success
    ).toBe(false);
    expect(
      eligibilityExclusionsSettingSchema.safeParse({
        rules: [{ citizenship: 'Morocco', residence: 'MA' }],
      }).success
    ).toBe(false);
  });
});

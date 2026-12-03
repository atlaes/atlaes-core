import { describe, expect, it } from 'vitest';
import { isNonProductionOrigin, originsForStage } from './allowed-origins';

const LIST = [
  'https://vbl.atlaes.de',
  'https://staging.vbl.atlaes.de',
  'https://www.germanypensionrefund.com',
  'http://localhost:3002',
  'http://127.0.0.1:3000',
];

describe('isNonProductionOrigin', () => {
  it('flags staging hosts, localhost and plain http', () => {
    expect(isNonProductionOrigin('https://staging.gpr.atlaes.de')).toBe(true);
    expect(isNonProductionOrigin('http://localhost:3000')).toBe(true);
    expect(isNonProductionOrigin('http://127.0.0.1:3000')).toBe(true);
    expect(isNonProductionOrigin('http://vbl.atlaes.de')).toBe(true);
    expect(isNonProductionOrigin('not a url')).toBe(true);
  });

  it('keeps production hosts', () => {
    expect(isNonProductionOrigin('https://admin.atlaes.de')).toBe(false);
    expect(isNonProductionOrigin('https://companypension.de')).toBe(false);
  });
});

describe('originsForStage', () => {
  it('production keeps only production origins', () => {
    expect(originsForStage(LIST, 'production')).toEqual([
      'https://vbl.atlaes.de',
      'https://www.germanypensionrefund.com',
    ]);
  });

  it('staging and unset stages keep the full list', () => {
    expect(originsForStage(LIST, 'staging')).toEqual(LIST);
    expect(originsForStage(LIST, undefined)).toEqual(LIST);
  });
});

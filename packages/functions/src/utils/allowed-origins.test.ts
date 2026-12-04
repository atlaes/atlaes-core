import { describe, expect, it } from 'vitest';
import {
  isNonProductionOrigin,
  originsForStage,
  parseAppOrigins,
} from './allowed-origins';

const LIST = [
  'https://vbl.atlaes.de',
  'https://staging.vbl.atlaes.de',
  'https://companypension.de',
  'http://localhost:3002',
];

const PROD =
  'https://new.germanypensionrefund.com,https://admin.germanypensionrefund.com';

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
    expect(isNonProductionOrigin('https://new.germanypensionrefund.com')).toBe(
      false
    );
  });
});

describe('parseAppOrigins', () => {
  it('splits, trims and drops trailing slashes', () => {
    expect(
      parseAppOrigins(' https://a.example.com/ , https://b.example.com ')
    ).toEqual(['https://a.example.com', 'https://b.example.com']);
  });

  it('drops empty and non-production entries', () => {
    expect(
      parseAppOrigins('https://staging.gpr.atlaes.de,,http://localhost:3002')
    ).toEqual([]);
    expect(parseAppOrigins(undefined)).toEqual([]);
  });
});

describe('originsForStage', () => {
  it('production answers exactly APP_ORIGINS, not the built-in list', () => {
    expect(originsForStage(LIST, 'production', PROD)).toEqual([
      'https://new.germanypensionrefund.com',
      'https://admin.germanypensionrefund.com',
    ]);
  });

  it('production without APP_ORIGINS allows nothing', () => {
    expect(originsForStage(LIST, 'production', '')).toEqual([]);
  });

  it('staging and unset stages keep the built-in list', () => {
    expect(originsForStage(LIST, 'staging', PROD)).toEqual(LIST);
    expect(originsForStage(LIST, undefined, undefined)).toEqual(LIST);
  });
});

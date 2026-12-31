import { describe, expect, it } from 'vitest';
import { otherSite, siteServiceOf } from './site-service';

describe('siteServiceOf', () => {
  it.each([
    ['https://www.germanypensionrefund.com', 'gpr'],
    ['https://staging.gpr.atlaes.de', 'gpr'],
    ['http://localhost:3002', 'gpr'],
    ['https://companypension.de', 'company_pension'],
    ['https://staging.vbl.atlaes.de/dashboard?x=1', 'company_pension'],
    ['http://localhost:3000', 'company_pension'],
    ['https://admin.vblrefund.com', null],
    ['https://staging.admin.atlaes.de', null],
    // Only the whole host counts.
    ['https://germanypensionrefund.com.example.org', null],
    ['https://example.org/?u=https://companypension.de', null],
    ['null', null],
    [undefined, null],
  ])('%s → %s', (origin, service) =>
    expect(siteServiceOf(origin, undefined)).toBe(service)
  );

  it("knows the stage's own GPR site", () =>
    expect(siteServiceOf('https://gpr.test', 'https://gpr.test/')).toBe('gpr'));
});

describe('otherSite', () => {
  it.each([
    [
      'gpr',
      'https://www.germanypensionrefund.com',
      'https://companypension.de',
    ],
    ['gpr', 'https://staging.gpr.atlaes.de', 'https://staging.vbl.atlaes.de'],
    ['gpr', 'http://localhost:3002', 'http://localhost:3000'],
    [
      'company_pension',
      'https://companypension.de',
      'https://www.germanypensionrefund.com',
    ],
    [
      'company_pension',
      'https://staging.vbl.atlaes.de',
      'https://staging.gpr.atlaes.de',
    ],
  ] as const)('from %s at %s: %s', (site, origin, url) => {
    const other = otherSite(site, origin, undefined);
    expect(other.url).toBe(url);
    expect(other.withdrawal).toContain(`${url}/withdraw-contract`);
    expect(other.withdrawal).not.toContain('{{');
  });

  it("uses the stage's own GPR site", () =>
    expect(
      otherSite('company_pension', undefined, 'https://gpr.test/').url
    ).toBe('https://gpr.test'));
});

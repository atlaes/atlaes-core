import { describe, expect, it } from 'vitest';
import { siteServiceOf } from './site-service';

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

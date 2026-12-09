import { describe, expect, it } from 'vitest';
import { isAutoAdminEmail } from './auth';
import {
  PRODUCTION_ADMIN_EMAILS,
  adminRoleUsable,
} from '../utils/admin-allowlist';

describe('isAutoAdminEmail', () => {
  it('admits only the named people on production', () => {
    for (const email of PRODUCTION_ADMIN_EMAILS) {
      expect(isAutoAdminEmail(email, 'production')).toBe(true);
    }
    expect(isAutoAdminEmail(' Johannes@ATLAES.de ', 'production')).toBe(true);
    // Company domains no longer make anyone admin on production.
    expect(isAutoAdminEmail('ops@atlaes.de', 'production')).toBe(false);
    expect(
      isAutoAdminEmail('Team@GermanyPensionRefund.com', 'production')
    ).toBe(false);
    expect(isAutoAdminEmail('dev@alibuas.com', 'production')).toBe(false);
    expect(isAutoAdminEmail('kkalibuas@gmail.com', 'production')).toBe(false);
  });

  it('keeps the company domains on staging and local development', () => {
    expect(isAutoAdminEmail('ops@atlaes.de', 'staging')).toBe(true);
    expect(isAutoAdminEmail('Dev@Alibuas.com', 'staging')).toBe(true);
    expect(isAutoAdminEmail('team@germanypensionrefund.com', undefined)).toBe(
      true
    );
  });

  it('admits the developer address on deployed non-production stages only', () => {
    expect(isAutoAdminEmail('kkalibuas@gmail.com', 'staging')).toBe(true);
    expect(isAutoAdminEmail(' KKalibuas@Gmail.com ', 'staging')).toBe(true);
    expect(isAutoAdminEmail('kkalibuas@gmail.com', undefined)).toBe(false);
    expect(isAutoAdminEmail('kkalibuas@gmail.com', '')).toBe(false);
  });

  it('refuses everyone else', () => {
    expect(isAutoAdminEmail('kalibuas@gmail.com', 'staging')).toBe(false);
    expect(isAutoAdminEmail('someone@gmail.com', 'staging')).toBe(false);
    expect(isAutoAdminEmail('x@atlaes.de.evil.com', 'staging')).toBe(false);
    expect(isAutoAdminEmail('x@germanpensionrefund.com', 'staging')).toBe(
      false
    );
    expect(
      isAutoAdminEmail('x@mail.germanypensionrefund.com', 'staging')
    ).toBe(false);
    expect(isAutoAdminEmail('johannes@atlaes.de.evil.com', 'production')).toBe(
      false
    );
  });
});

describe('adminRoleUsable', () => {
  it('on production only for the named people', () => {
    expect(adminRoleUsable('anna@atlaes.de', 'production')).toBe(true);
    expect(adminRoleUsable('former@atlaes.de', 'production')).toBe(false);
    expect(adminRoleUsable(undefined, 'production')).toBe(false);
  });

  it('elsewhere for any admin token', () => {
    expect(adminRoleUsable('x@example.com', 'staging')).toBe(true);
    expect(adminRoleUsable('x@example.com', undefined)).toBe(true);
  });
});

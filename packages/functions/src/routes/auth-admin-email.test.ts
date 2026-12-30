import { describe, expect, it } from 'vitest';
import { isAutoAdminEmail, promotesToAdmin } from './auth';
import {
  PRODUCTION_ADMIN_EMAILS,
  adminRoleUsable,
  isNamedAdmin,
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
    // The staff-role test account: staging only, like the address above.
    expect(isAutoAdminEmail('kkalibuas+casemanager@gmail.com', 'staging')).toBe(
      true
    );
    expect(
      isAutoAdminEmail('kkalibuas+casemanager@gmail.com', 'production')
    ).toBe(false);
    expect(adminRoleUsable('kkalibuas+casemanager@gmail.com', 'production')).toBe(
      false
    );
    for (const tester of [
      'kkalibuas+caller@gmail.com',
      'kkalibuas+manager2@gmail.com',
    ]) {
      expect(isAutoAdminEmail(tester, 'staging')).toBe(true);
      expect(isAutoAdminEmail(tester, 'production')).toBe(false);
      expect(adminRoleUsable(tester, 'production')).toBe(false);
    }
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
    expect(isAutoAdminEmail('x@mail.germanypensionrefund.com', 'staging')).toBe(
      false
    );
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

describe('promotesToAdmin', () => {
  const named = PRODUCTION_ADMIN_EMAILS[0];

  it('promotes a named admin even when an invite made them law_firm', () => {
    for (const stage of ['production', 'staging', undefined]) {
      expect(promotesToAdmin(named, 'law_firm', stage)).toBe(true);
      expect(
        promotesToAdmin(` ${named.toUpperCase()} `, 'law_firm', stage)
      ).toBe(true);
      expect(promotesToAdmin(named, 'user', stage)).toBe(true);
    }
  });

  it('leaves a firm member on an admin domain alone', () => {
    expect(promotesToAdmin('firm-test@atlaes.de', 'law_firm', 'staging')).toBe(
      false
    );
    // Other accounts on that domain still become admin there.
    expect(promotesToAdmin('ops@atlaes.de', 'user', 'staging')).toBe(true);
  });

  it('never touches admins or people off the list', () => {
    expect(promotesToAdmin(named, 'admin', 'production')).toBe(false);
    expect(promotesToAdmin('ops@atlaes.de', 'user', 'production')).toBe(false);
    expect(promotesToAdmin('someone@gmail.com', 'law_firm', 'staging')).toBe(
      false
    );
  });
});

describe('isNamedAdmin', () => {
  it('matches the named list on any stage, nothing else', () => {
    expect(isNamedAdmin(' Trixie@GermanyPensionRefund.com ')).toBe(true);
    expect(isNamedAdmin('team@germanypensionrefund.com')).toBe(false);
    expect(isNamedAdmin(undefined)).toBe(false);
  });
});

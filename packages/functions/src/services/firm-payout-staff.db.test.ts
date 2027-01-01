/** The payout right of a firm is not for ATLAES staff; an older grant shows. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { PRODUCTION_ADMIN_EMAILS } from '../utils/admin-allowlist';
import {
  auditLogs,
  lawFirmMembers,
  lawFirms,
  users,
} from '../drizzle/schema/shared';
import { isAtlaesStaff } from './firm-payout-staff';
import { LawFirmService } from './law-firm';
import { moveCheck } from './move-check';

const tag = `fps${Math.random().toString(36).slice(2, 8)}`;
const userIds: string[] = [];
let firmId = '';

async function member(name: string, role: string, rightPayouts = false) {
  const [u] = await db
    .insert(users)
    .values({ email: `${tag}-${name}@example.com`, emailVerified: true, role })
    .returning();
  userIds.push(u.id);
  const [m] = await db
    .insert(lawFirmMembers)
    .values({ lawFirmId: firmId, userId: u.id, rightPayouts })
    .returning();
  return { userId: u.id, id: m.id, email: u.email };
}
const payouts = async (id: string) =>
  (await db.select().from(lawFirmMembers).where(eq(lawFirmMembers.id, id)))[0]
    .rightPayouts;

beforeAll(async () => {
  const [f] = await db
    .insert(lawFirms)
    .values({ name: `Firm ${tag}`, active: true })
    .returning();
  firmId = f.id;
});
afterAll(async () => {
  await db.delete(lawFirmMembers).where(eq(lawFirmMembers.lawFirmId, firmId));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('payout right', () => {
  it('is refused for an ATLAES admin, not for a person of the firm', async () => {
    const staff = await member('staff', 'admin');
    const katja = await member('firm', 'law_firm');
    const give = (id: string) =>
      LawFirmService.setMemberRights(firmId, id, staff.userId, {
        payouts: true,
      });
    await expect(give(staff.id)).rejects.toThrow(
      /^Invalid rights: this person is ATLAES staff/
    );
    expect(await payouts(staff.id)).toBe(false);
    expect((await give(katja.id))?.rights.payouts).toBe(true);
    await LawFirmService.setMemberRights(firmId, katja.id, staff.userId, {
      payouts: false,
    });
  });

  it('a named admin counts as staff before the first sign-in', () => {
    const email = PRODUCTION_ADMIN_EMAILS[0];
    expect(isAtlaesStaff({ role: 'law_firm', email })).toBe(true);
    expect(isAtlaesStaff({ role: 'law_firm', email: 'a@example.com' })).toBe(
      false
    );
  });

  it('an older grant stays, is listed, and can be taken away', async () => {
    const old = await member('old', 'admin', true);
    const listed = async () =>
      (await moveCheck()).lines
        .find((l) => l.key === 'firm_payout_staff')!
        .items.filter((i) => i.detail === `Firm ${tag}`);
    expect(await listed()).toEqual([
      { claimId: null, name: old.email, detail: `Firm ${tag}` },
    ]);
    // Another right can still be changed.
    await LawFirmService.setMemberRights(firmId, old.id, old.userId, {
      letters: false,
    });
    expect(await payouts(old.id)).toBe(true);
    await LawFirmService.setMemberRights(firmId, old.id, old.userId, {
      payouts: false,
    });
    expect(await listed()).toEqual([]);
  });
});

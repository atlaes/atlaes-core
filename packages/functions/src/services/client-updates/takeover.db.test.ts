/**
 * Personal takeover of a client contact (migration 0104, launch task 70):
 * who may, whose name the client reads, and what it goes back to.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';

const sent = vi.hoisted(() => ({
  messages: [] as any[],
  updates: [] as any[],
}));
vi.mock('./emails/send', async (original) => ({
  ...(await original<object>()),
  sendClientUpdateEmail: vi.fn(async (m: any) => {
    sent.updates.push(m);
    return true;
  }),
  sendTaskNoticeEmail: vi.fn(async () => true),
}));
vi.mock('../email', async (original) => ({
  ...(await original<object>()),
  sendClientMessageEmail: vi.fn(async (_to: string, m: any) => {
    sent.messages.push(m);
    return true;
  }),
}));

import { db } from '../../utils/db';
import { AuthService } from '../../utils/auth';
import { auditLogs, profiles, users } from '../../drizzle/schema/shared';
import { claimsTable, claimWorkflowStates } from '../../drizzle/schema/claims';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import type { StaffRole } from '../../utils/staff-roles';
import clientUpdatesAdmin from '../../routes/client-updates-admin';
import { ClientMessagesService } from '../client-messages';
import { gprBrandedEmail } from '../email';
import { renderPayoutEmailHtml } from '../gpr-payout/email-templates/layout';
import { personalSignoff } from '../personal-signoff';
import { claimCase } from './case-columns';
import { renderClientUpdateHtml } from './emails/send';
import { ClientUpdatesService } from '.';
import { sendDraft } from '../../test/send-draft';

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/admin/client-updates', clientUpdatesAdmin);
const TEAM = 'Your Case Management Team';

type Person = { id: string; email: string; token: string };
const all: Person[] = [];
const claimIds: string[] = [];
let senior: Person;
let second: Person;
let caseManager: Person;
let caller: Person;
let nameless: Person;

async function person(who: string, staff?: StaffRole, name = true) {
  const email = `takeover-${who}-${tag}@example.com`;
  const role = staff ? 'admin' : 'user';
  const [u] = await db
    .insert(users)
    .values({ email, emailVerified: true, role })
    .returning();
  if (name)
    await db
      .insert(profiles)
      .values({ userId: u.id, firstName: who, lastName: 'Example' });
  if (staff) await db.insert(staffRoles).values({ userId: u.id, role: staff });
  const p = {
    id: u.id as string,
    email,
    token: AuthService.generateTokens({
      userId: u.id,
      email,
      emailVerified: true,
      role,
    }).accessToken,
  };
  all.push(p);
  return p;
}
async function claim(caseType = 'drv_refund') {
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: (await person(`c${claimIds.length}`)).id,
      status: 'submitted',
      caseType,
      firstName: 'Ana',
      lastName: 'Silva',
    })
    .returning();
  claimIds.push(c.id);
  await db
    .update(claimCase)
    .set({
      communicationOwner: 'Office',
      pensionOffice: 'DRV Test',
      lawFirmReleasedAt: new Date(),
    })
    .where(eq(claimCase.id, c.id));
  return c.id as string;
}
const post = async (
  who: Person,
  claimId: string,
  path: string,
  body: object
) => {
  const res = await app.request(
    `/api/admin/client-updates/claims/${claimId}/${path}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${who.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }
  );
  return { status: res.status, body: (await res.json()) as any };
};
const take = (who: Person, claimId: string) =>
  post(who, claimId, 'takeover', {
    role: 'Head of Claims',
    reason: 'Complaint',
  });
const draftOf = async (claimId: string) =>
  (
    await db
      .select()
      .from(clientUpdateTasks)
      .where(eq(clientUpdateTasks.claimId, claimId))
  )[0];

beforeAll(async () => {
  senior = await person('Rita', 'manager');
  second = await person('Sam', 'manager');
  caseManager = await person('Carl', 'case_manager');
  caller = await person('Cleo', 'caller');
  nameless = await person('Nemo', 'manager', false);
});
afterAll(async () => {
  const ids = all.map((p) => p.id);
  await db
    .delete(clientUpdateTasks)
    .where(inArray(clientUpdateTasks.claimId, claimIds));
  await db
    .delete(claimWorkflowStates)
    .where(inArray(claimWorkflowStates.claimId, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, ids));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(staffRoles).where(inArray(staffRoles.userId, ids));
  await db.delete(profiles).where(inArray(profiles.userId, ids));
  await db.delete(users).where(inArray(users.id, ids));
});

describe('personal takeover', () => {
  it('needs the capability, a name and a GPR case', async () => {
    const id = await claim();
    expect((await take(caseManager, id)).status).toBe(403);
    expect((await take(caller, id)).status).toBe(403);
    expect((await take(nameless, id)).status).toBe(400);
    expect((await take(senior, await claim('bav_cashout'))).status).toBe(400);
    expect((await ClientMessagesService.getContext(id))!.signature).toBe(TEAM);
  });

  it('signs open and new drafts and sends in the person’s name only', async () => {
    const id = await claim();
    await ClientUpdatesService.onHandedToLawFirm(id);
    expect((await draftOf(id)).draftBody).toContain(TEAM);
    expect((await take(senior, id)).status).toBe(201);
    const draft = await draftOf(id);
    expect(draft.draftBody).toMatch(/\nRita Example\nHead of Claims$/);
    expect(draft.draftBody).not.toContain(TEAM);

    const refused = await sendDraft(draft.id, caseManager);
    expect(refused.problems.join()).toContain('Rita Example has taken over');
    expect(sent.updates).toEqual([]);
    const res = await sendDraft(draft.id, senior);
    expect(res).toMatchObject({ sent: true, problems: [] });
    expect(sent.updates[0]).toMatchObject({
      fromName: 'Rita Example',
      replyTo: 'refund@germanypensionrefund.com',
    });
  });

  it('covers free messages, and asks for the signature', async () => {
    const id = await claim();
    await take(senior, id);
    const context = (await ClientMessagesService.getContext(id))!;
    expect(context).toMatchObject({
      fromName: 'Rita Example',
      signature: 'Rita Example\nHead of Claims',
      personalContact: { userId: senior.id },
    });
    const send = (who: Person, signature: string) =>
      ClientMessagesService.send(id, who, {
        subject: 'About your case',
        body: `Dear Ana,\n\nHello.\n\nKind regards,\n${signature}`,
      });
    expect(await send(caseManager, context.signature)).toMatchObject({
      sent: false,
    });
    expect(await send(senior, TEAM)).toMatchObject({ sent: false });
    expect(sent.messages).toEqual([]);
    expect(await send(senior, context.signature)).toMatchObject({ sent: true });
    expect(sent.messages[0].signer).toMatchObject({ name: 'Rita Example' });
  });

  it('passes on and goes back to what stood on the case', async () => {
    const id = await claim();
    await ClientUpdatesService.onHandedToLawFirm(id);
    await take(senior, id);
    expect((await take(senior, id)).status).toBe(400);
    expect((await take(second, id)).status).toBe(201);
    expect((await draftOf(id)).draftBody).toMatch(/\nSam Example\nHead of/);
    // The contact cannot be changed around it.
    await expect(
      ClientUpdatesService.updateCaseFields(
        id,
        { communicationOwner: 'X' },
        senior
      )
    ).rejects.toThrow('end the takeover first');
    expect(
      (await post(caseManager, id, 'takeover/end', { reason: 'Done now' }))
        .status
    ).toBe(403);
    expect(
      (await post(senior, id, 'takeover/end', { reason: 'Resolved' })).status
    ).toBe(200);
    expect(await ClientUpdatesService.getCase(id)).toMatchObject({
      communicationOwner: 'Office',
      communicationOwnerEmail: null,
      caseManagerSignature: null,
    });
    const draft = await draftOf(id);
    expect(draft.draftBody!.endsWith(TEAM)).toBe(true);
    // A text still signed by them does not go out.
    const late = await ClientMessagesService.send(id, caseManager, {
      subject: 'x',
      body: 'Hi\n\nKind regards,\nSam Example\nHead of Claims',
    });
    expect(late).toMatchObject({ sent: false });
  });
});

it('shows the photo beside the sign-off only when there is one', () => {
  const mail = {
    subject: 's',
    paragraphs: ['Hi <b>', 'Best regards,\nRita Example\nHead of Claims'],
  };
  const url = 'https://example.com/rita.jpg';
  const html = renderClientUpdateHtml({ ...mail, photo: url });
  expect(html).toContain(`<img src="${url}"`);
  expect(html).toContain('Rita Example<br>Head of Claims');
  expect(html).toContain('Hi &lt;b&gt;');
  expect(renderClientUpdateHtml(mail)).not.toContain('<img');

  const free = renderPayoutEmailHtml(
    gprBrandedEmail({
      subject: 's',
      heading: 's',
      paragraphs: ['Hello'],
      personal: {
        fromName: 'Rita Example',
        signoff: personalSignoff('Kind regards,\nRita Example', url),
      },
    })
  );
  expect(free).toContain(`<img src="${url}"`);
  expect(free).toContain('Kind regards,<br>Rita Example');
});

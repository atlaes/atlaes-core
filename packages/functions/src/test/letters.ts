/**
 * Staff, a law firm and made-up GPR cases for tests of the DRV letter queue
 * against PostgreSQL. Reading letters and the storage are replaced: `texts`
 * holds what the reading returns, by file name.
 */
import { Hono } from 'hono';
import { eq, inArray, or } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import {
  auditLogs,
  documents,
  lawFirmMembers,
  lawFirms,
  profiles,
  users,
} from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { deps } from '../services/drv-letters/filing';
import { readingDone } from '../services/drv-letters/intake';
import { translationsDone } from '../services/drv-letters/translation';
import { ClientUpdatesService } from '../services/client-updates';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import type { StaffRole } from '../utils/staff-roles';
import admin from '../routes/admin';
import lawFirmLettersRoutes, { adminLetters } from '../routes/law-firm-letters';
import { adminPayouts } from '../routes/law-firm-payouts';
import payoutAdmin from '../routes/payout-admin';
import rejectionsAdmin from '../routes/rejections-admin';
import refilingsAdmin, { firmRefilings } from '../routes/refilings';
import objectionsAdmin from '../routes/objections-admin';

type Who = 'manager' | 'case_manager' | 'caller' | 'client' | 'firm';

export function letterWorld(
  /** Further routes a test needs, mounted before /api/admin. */
  more: Record<string, Hono> = {}
) {
  const tag = Math.random().toString(36).slice(2, 8);
  const app = new Hono();
  for (const [path, routes] of Object.entries(more)) app.route(path, routes);
  app.route('/api/admin/letters', adminLetters);
  app.route('/api/admin/payouts', adminPayouts);
  app.route('/api/admin/payout', payoutAdmin);
  app.route('/api/admin/rejections', rejectionsAdmin);
  app.route('/api/admin/refilings', refilingsAdmin);
  app.route('/api/law-firm/refilings', firmRefilings);
  app.route('/api/admin/objections', objectionsAdmin);
  app.route('/api/admin', admin);
  app.route('/api/law-firm/letters', lawFirmLettersRoutes);

  const ids = {} as Record<Who, string>;
  const tokens = {} as Record<Who, string>;
  const userIds: string[] = [];
  const claimIds: string[] = [];
  const texts = new Map<string, string | string[]>();
  const realDeps = { ...deps };
  let firm = '';
  let cases = 0;
  let files = 0;

  async function makeUser(who: Who, role: string, staffRole?: StaffRole) {
    const email = `queue-${who}-${tag}@example.com`;
    const [u] = await db
      .insert(users)
      .values({ email, emailVerified: true, role })
      .returning();
    await db
      .insert(profiles)
      .values({ userId: u.id, firstName: 'Queue', lastName: who });
    if (staffRole)
      await db.insert(staffRoles).values({ userId: u.id, role: staffRole });
    userIds.push(u.id);
    ids[who] = u.id;
    tokens[who] = AuthService.generateTokens({
      userId: u.id,
      email,
      emailVerified: true,
      role,
      mfa: Math.floor(Date.now() / 1000),
    }).accessToken;
  }

  const call = (who: Who, method: string, path: string, body?: unknown) =>
    callWith(tokens[who], method, path, body);
  /** The same for somebody else, for example the client of a case. */
  async function callWith(
    token: string,
    method: string,
    path: string,
    body?: unknown
  ) {
    const form = body instanceof FormData;
    const res = await app.request(`/api${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'x-forwarded-for': '203.0.113.77',
        ...(form ? {} : { 'Content-Type': 'application/json' }),
      },
      body: form ? body : body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  }

  const one = async (table: any, where: any): Promise<any> =>
    (await db.select().from(table).where(where))[0];
  const letterOf = (sourceId: string) =>
    one(lawFirmLetters, eq(lawFirmLetters.sourceId, sourceId));

  function pdf(text: string | string[] | null) {
    const name = `letter-${++files}-${tag}.pdf`;
    if (text) texts.set(name, text);
    return new File([`%PDF-1.4 ${name}`], name, { type: 'application/pdf' });
  }

  return {
    ids,
    tag,
    texts,
    call,
    callWith,
    one,
    letterOf,
    pdf,
    firmId: () => firm,
    taskOf: (dedupeKey: string) =>
      one(staffTasks, eq(staffTasks.dedupeKey, dedupeKey)),
    queue: async (query = '') =>
      (
        await call(
          'case_manager',
          'GET',
          `/admin/letters/queue?pageSize=100${query}`
        )
      ).body,
    handoff: (over: object = {}) => ({
      externalReference: `MAN-${tag}`,
      responsiblePerson: 'Person on the manual list',
      deadline: addDaysIso(todayBerlin(), 5),
      handoffNote: 'Scan handed over',
      ...over,
    }),

    /** A client with one claim; the VSNR is made up. */
    async newCase(over: Partial<typeof claimsTable.$inferInsert> = {}) {
      cases++;
      const [u] = await db
        .insert(users)
        .values({
          email: `queue-client${cases}-${tag}@example.com`,
          emailVerified: true,
          role: 'user',
        })
        .returning();
      userIds.push(u.id);
      const lastName = `Qq${tag}${String.fromCharCode(64 + cases)}`;
      const vsnr = `${10 + cases}010190Q${500 + cases}`;
      const [c] = await db
        .insert(claimsTable)
        .values({
          userId: u.id,
          caseType: 'drv_refund',
          handlingRoute: 'law_firm',
          status: 'submitted',
          workflowState: 'submitted',
          submittedAt: new Date(),
          lawFirmId: firm,
          lawFirmCaseState: 'new',
          lawFirmAssignedAt: new Date(),
          lawFirmReleasedAt: new Date(),
          firstName: 'Mei',
          lastName,
          vsnr,
          ...over,
        })
        .returning();
      claimIds.push(c.id);
      return {
        id: c.id as string,
        userId: u.id as string,
        lastName,
        vsnr,
        letter: [
          'Deutsche Rentenversicherung',
          'Frau',
          `Mei ${lastName}`,
          `Versicherungsnummer: ${vsnr}`,
          'Datum: 01.12.2026',
          'Bitte senden Sie uns eine Kopie Ihres Reisepasses.',
        ].join('\n'),
      };
    },

    async clientLetter(
      c: { userId: string },
      text: string | string[] | null,
      meta: { note?: string } = {}
    ) {
      const r = await ClientUpdatesService.uploadLetter(
        c.userId,
        pdf(text),
        meta
      );
      await readingDone();
      await translationsDone();
      return letterOf(r.letterId);
    },

    async start() {
      deps.ocr = async ({ name }) => {
        const text = texts.get(name);
        if (!text) throw new Error('No readable text');
        return text;
      };
      deps.download = async () => Buffer.from('stored file');
      await makeUser('manager', 'admin', 'manager');
      await makeUser('case_manager', 'admin', 'case_manager');
      await makeUser('caller', 'admin', 'caller');
      await makeUser('client', 'user');
      await makeUser('firm', 'law_firm');
      const [f] = await db
        .insert(lawFirms)
        .values({ name: `Queue ${tag}`, active: true })
        .returning();
      firm = f.id;
      await db
        .insert(lawFirmMembers)
        .values({ lawFirmId: firm, userId: ids.firm, role: 'member' });
    },

    async stop() {
      Object.assign(deps, realDeps);
      const letters = await db
        .delete(lawFirmLetters)
        .where(
          or(
            inArray(lawFirmLetters.knownClaimId, claimIds),
            eq(lawFirmLetters.lawFirmId, firm)
          )
        )
        .returning({ id: lawFirmLetters.id });
      const sources = letters.map((l: { id: string }) => l.id);
      if (sources.length)
        await db
          .delete(staffTasks)
          .where(inArray(staffTasks.sourceId, sources));
      await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
      await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
      await db.delete(documents).where(inArray(documents.userId, userIds));
      await db.delete(lawFirmMembers).where(eq(lawFirmMembers.lawFirmId, firm));
      await db.delete(profiles).where(inArray(profiles.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
      await db.delete(lawFirms).where(eq(lawFirms.id, firm));
    },
  };
}

/**
 * A law firm, staff and clients for tests about money that came in: bank
 * statements a person confirmed, decisions, signatures. All made up.
 */
import { randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { eq, inArray } from 'drizzle-orm';
import app from '../index';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { lawFirms, users } from '../drizzle/schema/shared';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { claimsTable } from '../drizzle/schema/claims';
import { payoutReleases } from '../drizzle/schema/payout';
import {
  fundsReceipts,
  invoices,
  payoutLines,
  statementImports,
  statementLines,
} from '../drizzle/schema/payout-queue';
import { clearPayoutAccountCache } from '../services/payout-accounts';
import { PayoutFlowService } from '../services/payout-flow';
import { todayBerlin } from '../services/payout-flow/deadlines';
import { StatementImportService } from '../services/statement-import';

type Role = 'manager' | 'case_manager' | 'caller';

/** A drawn signature. */
export function signature(w = 120, h = 40): string {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let i = 0; i < w * h; i++)
    if ((i * 7919) % 13 < 3)
      raw[Math.floor(i / w) * (w * 4 + 1) + 1 + (i % w) * 4 + 3] = 255;
  return (
    'data:image/png;base64,' +
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw)),
      chunk('IEND', Buffer.alloc(0)),
    ]).toString('base64')
  );
}

export type MoneyCase = Awaited<ReturnType<MoneyWorld['newCase']>>;
export type MoneyWorld = ReturnType<typeof moneyWorld>;

export function moneyWorld() {
  const tag = Math.random()
    .toString(36)
    .replace(/[^a-z]/g, '')
    .slice(0, 7)
    .padEnd(7, 'x');
  const ids = {} as Record<Role, string>;
  const tokens = {} as Record<Role, string>;
  let firm = '';
  let n = 0;
  const actor = (role: Role = 'manager') => ({ id: ids[role] });

  return {
    tag,
    ids,
    actor,
    firmId: () => firm,

    async start() {
      process.env.ATLAES_IBAN = 'DE02 1001 0010 0006 8201 01';
      clearPayoutAccountCache();
      const [f] = await db
        .insert(lawFirms)
        .values({ name: `Money ${tag}`, active: true })
        .returning();
      firm = f.id;
      for (const role of ['manager', 'case_manager', 'caller'] as const) {
        const [u] = await db
          .insert(users)
          .values({
            email: `money-${role}-${tag}@example.com`,
            emailVerified: true,
            role: 'admin',
          })
          .returning();
        ids[role] = u.id;
        await db.insert(staffRoles).values({ userId: u.id, role });
        tokens[role] = AuthService.generateTokens({
          userId: u.id,
          email: u.email,
          emailVerified: true,
          role: 'admin',
          mfa: Math.floor(Date.now() / 1000),
        }).accessToken;
      }
    },

    async stop() {
      const own = (
        await db
          .select({ id: claimsTable.id })
          .from(claimsTable)
          .where(eq(claimsTable.lawFirmId, firm))
      ).map((c: { id: string }) => c.id);
      if (own.length) {
        await db.delete(payoutLines).where(inArray(payoutLines.claimId, own));
        await db.delete(invoices).where(inArray(invoices.claimId, own));
        await db
          .delete(fundsReceipts)
          .where(inArray(fundsReceipts.claimId, own));
      }
      await db
        .delete(statementImports)
        .where(eq(statementImports.lawFirmId, firm));
      await db.delete(claimsTable).where(eq(claimsTable.lawFirmId, firm));
    },

    async call(
      who: Role,
      method: string,
      path: string,
      body?: unknown
    ): Promise<{ status: number; body: any }> {
      const res = await app.request(`/api${path}`, {
        method,
        headers: {
          'x-forwarded-for': '203.0.113.78',
          Authorization: `Bearer ${tokens[who]}`,
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let json: unknown = text;
      try {
        json = JSON.parse(text);
      } catch {
        // A file.
      }
      return { status: res.status, body: json };
    },

    async newCase(over: Partial<typeof claimsTable.$inferInsert> = {}) {
      n++;
      const [u] = await db
        .insert(users)
        .values({
          email: `money-client${n}-${tag}@example.com`,
          emailVerified: true,
        })
        .returning();
      const [c] = await db
        .insert(claimsTable)
        .values({
          userId: u.id,
          caseType: 'drv_refund',
          handlingRoute: 'law_firm',
          status: 'submitted',
          submittedAt: new Date(),
          lawFirmId: firm,
          firstName: 'Mei',
          lastName: `Q${tag}${String.fromCharCode(96 + n)}`,
          vsnr: `${10 + n}010190Q${500 + n}`,
          lawFirmRef: `${50000 + n}-26`,
          currentCountry: 'Germany',
          bankCountry: 'Germany',
          preferredCurrency: 'EUR',
          deregistrationSurcharge: false,
          ...over,
        })
        .returning();
      const name = `${c.firstName} ${c.lastName}`;
      return {
        id: c.id as string,
        userId: u.id as string,
        az: c.lawFirmRef as string,
        vsnr: c.vsnr as string,
        name,
        /** A reference that books by itself. */
        text: `AZ ${c.lawFirmRef} ${name}`,
      };
    },

    /**
     * A statement a person confirmed, with these credits. They wait for a
     * case until `StatementImportService` looks at them.
     */
    async credits(
      rows: [reference: string, amount: number][],
      over: Partial<typeof statementImports.$inferInsert> = {}
    ) {
      const [imp] = await db
        .insert(statementImports)
        .values({
          lawFirmId: firm,
          uploadedBy: ids.manager,
          fileName: `${randomUUID()}.csv`,
          fileKind: 'csv',
          columnMap: {},
          state: 'done',
          fileRows: rows.length,
          confirmedAt: new Date(),
          confirmedBy: ids.manager,
          ...over,
        })
        .returning();
      const lines = await db
        .insert(statementLines)
        .values(
          rows.map(([reference, amount], i) => ({
            importId: imp.id,
            lawFirmId: firm,
            lineNo: i + 1,
            dedupeHash: randomUUID(),
            amount: amount.toFixed(2),
            valueDate: todayBerlin(),
            reference,
            payer: 'DRV Bund',
            status: 'unmatched' as const,
          }))
        )
        .returning();
      return {
        importId: imp.id as string,
        lines: lines
          .sort(
            (a: { lineNo: number }, b: { lineNo: number }) =>
              a.lineNo - b.lineNo
          )
          .map((l: { id: string }) => l.id) as string[],
      };
    },

    async line(id: string) {
      const [l] = await db
        .select()
        .from(statementLines)
        .where(eq(statementLines.id, id));
      return l as typeof statementLines.$inferSelect;
    },

    async releases(claimId: string) {
      return (await db
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.claimId, claimId))
        .orderBy(
          payoutReleases.createdAt
        )) as (typeof payoutReleases.$inferSelect)[];
    },

    decide: (
      claimId: string,
      refundAmountEur: number,
      over: Partial<Parameters<typeof PayoutFlowService.recordDecision>[1]> = {}
    ) =>
      PayoutFlowService.recordDecision(
        claimId,
        {
          file: new File([Buffer.from('%PDF-1.4\n%%EOF')], 'bescheid.pdf', {
            type: 'application/pdf',
          }),
          receivedAt: todayBerlin(),
          decisionDate: todayBerlin(),
          refundAmountEur,
          runExtraction: false,
          confirmRefundDecision: true,
          ...over,
        },
        actor()
      ),

    /** Staff assign a credit that waits. */
    assign: (lineId: string, claimId: string, role: Role = 'case_manager') =>
      StatementImportService.assign({
        lineId,
        claimId,
        adminId: ids[role],
        note: 'Name in the letter of the bank',
      }),

    /** The client reviews the decision, enters an account and signs. */
    async sign(c: { id: string; userId: string; name: string }, id: string) {
      const [r] = await db
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.id, id));
      if (!r.invoiceNumber)
        await PayoutFlowService.setInvoiceNumber(id, `T-${id.slice(0, 8)}`);
      await PayoutFlowService.confirmDecision(c.userId, r.decisionId!);
      await PayoutFlowService.chooseDestination(c.userId, id, {
        country: 'DE',
        currency: 'EUR',
      });
      const saved = await PayoutFlowService.saveBankDetails(c.userId, id, 'A', {
        accountHolder: c.name,
        bank: 'Example Bank',
        // The example number of the IBAN standard.
        account: 'DE89 3704 0044 0532 0130 00',
      } as never);
      if (saved.release.reviewRequired)
        await PayoutFlowService.clearReview(id, actor());
      const z = await PayoutFlowService.previewZe(c.userId, id);
      if (z.blockers.length) throw new Error(z.blockers.join('; '));
      await PayoutFlowService.sign(c.userId, id, {
        signatureDataUrl: signature(),
        ip: null,
        version: z.version!,
      });
    },
  };
}

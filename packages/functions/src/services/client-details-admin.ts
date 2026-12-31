/**
 * Ops view and change a client's contact details on the admin claim page
 * when the client reports a change by e-mail or phone, e.g. a move during
 * the process. Clients cannot change these themselves after submitting.
 *
 * - Current address and phone are the claim's (claims.current_*,
 *   claims.phone): letters, invoices and the DRV pack use them.
 * - The e-mail is the client's account e-mail (users.email): they sign in
 *   with it and every e-mail goes to it, for all of the account's claims.
 *   Only client accounts can be changed here, never staff accounts.
 *
 * Every change is written to the claim timeline and the audit log with the
 * value before and after.
 */
import { and, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../utils/db';
import { auditLogs, users } from '../drizzle/schema/shared';
import {
  claimsTable,
  claimWorkflowStates,
  resolveCaseType,
} from '../drizzle/schema/claims';
import { frozenReason } from './drv-pack-data-admin';
import { syncSignatureTask } from './identity-signature-task';
import { linkSignupsToAccount } from './partners';
import { officeFactsChanged } from './paper-originals/exits';

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const requiredText = (max: number, label: string) =>
  z.string().trim().min(1, `${label} cannot be empty`).max(max);

export const clientDetailsSchema = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .email('Enter a valid e-mail address')
      .max(255)
      .optional(),
    phone: optionalText(50),
    currentAddressLine1: requiredText(255, 'Address line 1').optional(),
    currentAddressLine2: optionalText(255),
    currentPostalCode: optionalText(20),
    currentCity: requiredText(100, 'City').optional(),
    currentCountry: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/, 'Use the two-letter country code, e.g. AU')
      .optional(),
  })
  .strict();
export type ClientDetailsInput = z.infer<typeof clientDetailsSchema>;

const CLAIM_FIELDS = [
  'phone',
  'currentAddressLine1',
  'currentAddressLine2',
  'currentPostalCode',
  'currentCity',
  'currentCountry',
] as const;
type ClaimField = (typeof CLAIM_FIELDS)[number];
const ADDRESS_FIELDS: ClaimField[] = [
  'currentAddressLine1',
  'currentAddressLine2',
  'currentPostalCode',
  'currentCity',
  'currentCountry',
];

export interface ClientDetailsState {
  values: Record<ClaimField | 'email', string | null>;
  /** Other claims on the same account, which share the e-mail. */
  otherClaimsOnAccount: number;
  /** Set when the DRV pack is frozen: a new address is not in it. */
  packNote: string | null;
}

export class ClientDetailsError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409
  ) {
    super(message);
  }
}

async function load(claimId: string) {
  const [row] = await db
    .select({ claim: claimsTable, email: users.email, role: users.role })
    .from(claimsTable)
    .leftJoin(users, eq(users.id, claimsTable.userId))
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!row) throw new ClientDetailsError('Claim not found', 404);
  return row;
}
type Row = Awaited<ReturnType<typeof load>>;

async function stateOf(row: Row): Promise<ClientDetailsState> {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(claimsTable)
    .where(
      and(
        eq(claimsTable.userId, row.claim.userId),
        ne(claimsTable.id, row.claim.id)
      )
    );
  const values = Object.fromEntries(
    CLAIM_FIELDS.map((f) => [f, (row.claim[f] as string | null) ?? null])
  ) as Record<ClaimField, string | null>;
  const frozen =
    resolveCaseType(row.claim) === 'drv_refund'
      ? frozenReason(row.claim)
      : null;
  return {
    values: { ...values, email: row.email ?? null },
    otherClaimsOnAccount: n,
    packNote: frozen
      ? `${frozen} A changed address is not in it. ${
          row.claim.lawFirmSubmittedAt || row.claim.submissionDispatchedAt
            ? 'It was already sent and stays as it is.'
            : 'After a change, replace the pack.'
        }`
      : null,
  };
}

export class ClientDetailsService {
  static async get(claimId: string): Promise<ClientDetailsState> {
    return stateOf(await load(claimId));
  }

  static async update(
    claimId: string,
    adminUserId: string,
    input: ClientDetailsInput
  ): Promise<ClientDetailsState> {
    const row = await load(claimId);
    const { claim } = row;

    const patch: Partial<Record<ClaimField, string | null>> = {};
    const before: Record<string, unknown> = {};
    for (const f of CLAIM_FIELDS) {
      if (input[f] === undefined) continue;
      if ((claim[f] ?? null) === input[f]) continue;
      patch[f] = input[f] as string | null;
      before[f] = claim[f] ?? null;
    }
    const newEmail =
      input.email !== undefined && input.email !== row.email
        ? input.email
        : null;

    if (newEmail) {
      if (row.role && row.role !== 'user') {
        throw new ClientDetailsError(
          'This account belongs to staff or a law firm; its e-mail is not changed here',
          409
        );
      }
      const [taken] = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            sql`lower(${users.email}) = ${newEmail}`,
            ne(users.id, claim.userId)
          )
        )
        .limit(1);
      if (taken) {
        throw new ClientDetailsError(
          'Another account already uses this e-mail address',
          409
        );
      }
      before.email = row.email;
    }
    if (Object.keys(patch).length === 0 && !newEmail) return stateOf(row);

    const after: Record<string, unknown> = { ...patch };
    if (newEmail) after.email = newEmail;
    const now = new Date();
    await db.transaction(async (tx: any) => {
      if (Object.keys(patch).length) {
        await tx
          .update(claimsTable)
          .set({ ...patch, updatedAt: now })
          .where(eq(claimsTable.id, claimId));
        // A signed document may show the old address.
        if (resolveCaseType(claim) === 'drv_refund')
          await syncSignatureTask(tx, claimId, adminUserId);
      }
      if (newEmail) {
        // Sign-ups not linked yet are matched by the old address only.
        if (row.email) await linkSignupsToAccount(tx, claim.userId, row.email);
        await tx
          .update(users)
          .set({ email: newEmail, updatedAt: now })
          .where(eq(users.id, claim.userId));
      }
      await tx.insert(claimWorkflowStates).values({
        claimId,
        state: claim.status,
        previousState: claim.status,
        triggeredBy: 'admin',
        metadata: {
          adminUserId,
          action: 'client_details_update',
          addressChanged: ADDRESS_FIELDS.some((f) => f in patch),
          before,
          after,
        },
      });
      await tx.insert(auditLogs).values({
        userId: adminUserId,
        action: 'claim_client_details_updated',
        resource: 'claim',
        resourceId: claimId,
        details: { before, after },
      });
      if (Object.keys(patch).length) await officeFactsChanged(tx, claimId);
    });

    return stateOf({
      ...row,
      claim: { ...claim, ...patch, updatedAt: now } as Row['claim'],
      email: newEmail ?? row.email,
    });
  }
}

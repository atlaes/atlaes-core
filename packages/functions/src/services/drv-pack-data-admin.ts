/**
 * Ops view and complete the DRV pack data of a GPR (drv_refund) case on the
 * admin claim page: the VSNR, sex and German contribution months the
 * V0901/A1310/A1002 need, and the move-out date and last German address
 * when the client uploaded an Abmeldebestätigung instead of typing them.
 *
 * The GPR wizard collects most of this (sv_nummer → vsnr, gender → sex,
 * german_contribution_months), but the SV number is optional and the
 * Abmeldung upload path skips the address fields, so without this the pack
 * could stay blocked with no way for ops to unblock it.
 *
 * Editable until the pack is frozen: the law firm's first download
 * (submission_pack_s3_key) or, on the direct route, the release for
 * dispatch (the draft direct pack is rebuilt on regenerate).
 */

import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../utils/db';
import { auditLogs } from '../drizzle/schema/shared';
import {
  claimsTable,
  claimWorkflowStates,
  resolveCaseType,
} from '../drizzle/schema/claims';
import { drvPackClientFromClaim } from './law-firm-pack';
import { withInsuredPerson, type LateSpouseDetails } from './survivor-claim';
import { withSurvivorPack, type SurvivorPackFlag } from './survivor-pack';
import { officeFactsChanged } from './paper-originals/exits';
import { syncSignatureTask } from './identity-signature-task';

export const DRV_PACK_SEXES = ['male', 'female', 'diverse', 'none'] as const;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

export const drvPackDataSchema = z
  .object({
    vsnr: z
      .string()
      .transform((v) => v.replace(/\s+/g, '').toUpperCase())
      .pipe(
        z
          .string()
          .regex(
            /^(\d{8}[A-Z]\d{3})?$/,
            'A VSNR has 12 characters: 8 digits, a letter, 3 digits'
          )
      )
      .transform((v) => (v === '' ? null : v))
      .nullable()
      .optional(),
    sex: z.enum(DRV_PACK_SEXES).nullable().optional(),
    germanContributionMonths: z
      .number()
      .int()
      .min(1)
      .max(600)
      .nullable()
      .optional(),
    moveOutDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
      .nullable()
      .optional(),
    germanStreet: optionalText(255),
    germanPostalCode: optionalText(20),
    germanCity: optionalText(100),
    /**
     * Let the pack go without a VSNR (the client has none; the DRV finds
     * the account by name, birth data and the last German address).
     */
    vsnrWaived: z.boolean().optional(),
    /** Survivor pack: never left Germany, or nobody knows the day. */
    leftGermanyUnknown: z.boolean().optional(),
  })
  .strict();
export type DrvPackDataInput = z.infer<typeof drvPackDataSchema>;

const FIELDS = [
  'vsnr',
  'sex',
  'germanContributionMonths',
  'moveOutDate',
  'germanStreet',
  'germanPostalCode',
  'germanCity',
] as const;
type Field = (typeof FIELDS)[number];

export interface DrvPackDataState {
  /** False for VBL / bAV cases, which have no DRV pack. */
  applicable: boolean;
  frozen: boolean;
  frozenReason: string | null;
  values: Record<Field, string | number | null>;
  /** Survivor pack: all but the sex is about the late spouse. */
  lateSpouseIsInsured: boolean;
  /** Survivor pack: the day of leaving stays empty on purpose. */
  leftGermanyUnknown: boolean;
  /** What the client typed, for reference next to the pack values. */
  intake: { svNummer: string | null; gender: string | null };
  /** Labels the pack builder still reports as missing. */
  missing: string[];
  /** When ops allowed the pack without a VSNR, or null. */
  vsnrWaivedAt: string | null;
}

export class DrvPackDataError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409
  ) {
    super(message);
  }
}

async function loadClaim(claimId: string) {
  const [claim] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!claim) throw new DrvPackDataError('Claim not found', 404);
  return claim;
}
type ClaimRow = Awaited<ReturnType<typeof loadClaim>>;

/** Why the pack data can no longer change, or null while it can. */
export function frozenReason(claim: {
  directPackReleasedAt: Date | null;
  handlingRoute: string | null;
  submissionPackS3Key: string | null;
}): string | null {
  if (claim.directPackReleasedAt)
    return 'The direct pack is released for dispatch.';
  if (claim.handlingRoute !== 'direct' && claim.submissionPackS3Key)
    return 'The law firm has downloaded the submission pack, which is frozen.';
  return null;
}

function stateOf(claim: ClaimRow & SurvivorPackFlag): DrvPackDataState {
  const applicable = resolveCaseType(claim) === 'drv_refund';
  const reason = frozenReason(claim);
  const values = Object.fromEntries(
    FIELDS.map((f) => [f, (claim[f] as string | number | null) ?? null])
  ) as Record<Field, string | number | null>;
  return {
    applicable,
    frozen: reason !== null,
    frozenReason: reason,
    values,
    intake: {
      svNummer: claim.survivorPack
        ? (claim.lateSpouse?.svNummer ?? null)
        : claim.svNummer,
      gender: claim.gender,
    },
    lateSpouseIsInsured: claim.survivorPack === true,
    leftGermanyUnknown:
      claim.survivorPack === true && !!claim.lateSpouse?.leftGermanyUnknown,
    missing: applicable ? drvPackClientFromClaim(claim).missing : [],
    vsnrWaivedAt: claim.vsnrWaivedAt
      ? new Date(claim.vsnrWaivedAt).toISOString()
      : null,
  };
}

/**
 * Survivor pack: all but the sex and the waiver belongs to the late spouse
 * and is kept there, so that what the client entered about themselves is
 * never printed as the late spouse's. The number also goes to the claim's
 * own column, where payouts and letters look a claim up.
 */
async function writeInsuredPerson(
  tx: any,
  claimId: string,
  patch: Partial<Record<string, unknown>>,
  now: Date
): Promise<LateSpouseDetails> {
  const { sex, vsnr, vsnrWaivedAt, ...theirs } = patch;
  const [row] = await tx
    .select({ lateSpouse: claimsTable.lateSpouse })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .for('update');
  const lateSpouse = Object.fromEntries(
    Object.entries({
      ...(row.lateSpouse ?? {}),
      ...theirs,
      ...(vsnr === undefined ? {} : { svNummer: vsnr }),
    }).filter(([, v]) => v !== null && v !== undefined)
  ) as LateSpouseDetails;
  await tx
    .update(claimsTable)
    .set({
      lateSpouse,
      ...(sex === undefined ? {} : { sex }),
      ...(vsnr === undefined ? {} : { vsnr }),
      ...(vsnrWaivedAt === undefined ? {} : { vsnrWaivedAt }),
      updatedAt: now,
    })
    .where(eq(claimsTable.id, claimId));
  return lateSpouse;
}

export class DrvPackDataService {
  static async get(claimId: string): Promise<DrvPackDataState> {
    return stateOf(await withSurvivorPack(await loadClaim(claimId)));
  }

  static async update(
    claimId: string,
    adminUserId: string,
    input: DrvPackDataInput
  ): Promise<DrvPackDataState> {
    const claim = await withSurvivorPack(await loadClaim(claimId));
    if (resolveCaseType(claim) !== 'drv_refund')
      throw new DrvPackDataError('Only DRV refund cases have a DRV pack', 409);
    const reason = frozenReason(claim);
    if (reason) throw new DrvPackDataError(reason, 409);

    const now = new Date();
    const patch: Partial<Record<Field, string | number | null>> & {
      vsnrWaivedAt?: Date | null;
      leftGermanyUnknown?: boolean;
    } = {};
    const before: Partial<
      Record<Field | 'vsnrWaivedAt' | 'leftGermanyUnknown', unknown>
    > = {};
    for (const f of FIELDS) {
      if (input[f] === undefined) continue;
      if ((claim[f] ?? null) === input[f]) continue;
      patch[f] = input[f] as string | number | null;
      before[f] = claim[f] ?? null;
    }
    if (
      input.vsnrWaived !== undefined &&
      input.vsnrWaived !== !!claim.vsnrWaivedAt
    ) {
      patch.vsnrWaivedAt = input.vsnrWaived ? now : null;
      before.vsnrWaivedAt = claim.vsnrWaivedAt ?? null;
    }
    if (input.leftGermanyUnknown !== undefined && !claim.survivorPack)
      throw new DrvPackDataError(
        'Only the pack of a surviving spouse can go without the day of leaving Germany',
        400
      );
    const unknown = input.leftGermanyUnknown;
    if (
      unknown !== undefined &&
      unknown !== stateOf(claim).leftGermanyUnknown
    ) {
      patch.leftGermanyUnknown = unknown;
      before.leftGermanyUnknown = !unknown;
    }
    if (Object.keys(patch).length === 0) return stateOf(claim);

    let lateSpouse = claim.lateSpouse;
    await db.transaction(async (tx: any) => {
      if (claim.survivorPack)
        lateSpouse = await writeInsuredPerson(tx, claimId, patch, now);
      else
        await tx
          .update(claimsTable)
          .set({ ...patch, updatedAt: now })
          .where(eq(claimsTable.id, claimId));
      await syncSignatureTask(tx, claimId, adminUserId);
      await tx.insert(claimWorkflowStates).values({
        claimId,
        state: claim.status,
        previousState: claim.status,
        triggeredBy: 'admin',
        metadata: {
          adminUserId,
          action: 'drv_pack_data_update',
          before,
          after: patch,
        },
      });
      await tx.insert(auditLogs).values({
        userId: adminUserId,
        action: 'claim_drv_pack_data_updated',
        resource: 'claim',
        resourceId: claimId,
        details: { before, after: patch },
      });
      await officeFactsChanged(tx, claimId);
    });
    const after = { ...claim, ...patch, lateSpouse } as ClaimRow;
    return stateOf(claim.survivorPack ? withInsuredPerson(after) : after);
  }
}

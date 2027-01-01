/**
 * What only staff can say for the V0901 of a surviving spouse (launch task
 * 182): the client's marital status today (section 3) and whether there are
 * other survivors (3.1). Kept with the other V0901 answers of the claim,
 * under their own key, and frozen with the pack like them.
 */
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { auditLogs } from '../drizzle/schema/shared';
import { claimsTable, claimWorkflowStates } from '../drizzle/schema/claims';
import { db } from '../utils/db';
import { survivorAnswersOf } from './drv-pack/survivor';
import { frozenReason } from './drv-pack-data-admin';
import { syncSignatureTask } from './identity-signature-task';
import { withSurvivorPack } from './survivor-pack';

export const survivorAnswersSchema = z
  .object({
    /** Written on the form as it is typed. */
    maritalStatus: z
      .string()
      .trim()
      .max(40)
      .transform((v) => v || null)
      .nullable(),
    otherSurvivors: z.boolean().nullable(),
  })
  .strict();
export type SurvivorAnswersInput = z.infer<typeof survivorAnswersSchema>;

export interface SurvivorPackState extends SurvivorAnswersInput {
  /** The pack of this claim is built here (services/survivor-pack.ts). */
  applicable: boolean;
  frozenReason: string | null;
}

export class SurvivorPackError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409
  ) {
    super(message);
  }
}

async function load(claimId: string, exec: any, lock = false) {
  const query = exec
    .select({
      status: claimsTable.status,
      claimType: claimsTable.claimType,
      handlingRoute: claimsTable.handlingRoute,
      v0901Answers: claimsTable.v0901Answers,
      directPackReleasedAt: claimsTable.directPackReleasedAt,
      submissionPackS3Key: claimsTable.submissionPackS3Key,
    })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  const [claim] = await (lock ? query.for('update') : query);
  if (!claim) throw new SurvivorPackError('Claim not found', 404);
  return withSurvivorPack(claim as typeof claimsTable.$inferSelect, exec);
}

function stateOf(claim: Awaited<ReturnType<typeof load>>): SurvivorPackState {
  const { maritalStatus, otherSurvivors } = survivorAnswersOf(
    claim.v0901Answers
  );
  return {
    applicable: !!claim.survivorPack,
    frozenReason: frozenReason(claim),
    maritalStatus: maritalStatus ?? null,
    otherSurvivors: otherSurvivors ?? null,
  };
}

export async function getSurvivorAnswers(
  claimId: string
): Promise<SurvivorPackState> {
  return stateOf(await load(claimId, db));
}

export async function saveSurvivorAnswers(
  claimId: string,
  adminUserId: string,
  input: SurvivorAnswersInput
): Promise<SurvivorPackState> {
  return db.transaction(async (tx: any) => {
    const claim = await load(claimId, tx, true);
    const state = stateOf(claim);
    if (!state.applicable)
      throw new SurvivorPackError(
        'The DRV pack of this claim is not built as a surviving spouse’s pack',
        409
      );
    if (state.frozenReason)
      throw new SurvivorPackError(state.frozenReason, 409);
    const before = claim.v0901Answers ?? null;
    const after = {
      ...(before ?? {}),
      survivor: input,
    } as unknown as typeof before;
    await tx
      .update(claimsTable)
      .set({ v0901Answers: after, updatedAt: new Date() })
      .where(eq(claimsTable.id, claimId));
    await syncSignatureTask(tx, claimId, adminUserId);
    await tx.insert(claimWorkflowStates).values({
      claimId,
      state: claim.status,
      previousState: claim.status,
      triggeredBy: 'admin',
      metadata: { adminUserId, action: 'v0901_answers_update', before, after },
    });
    await tx.insert(auditLogs).values({
      userId: adminUserId,
      action: 'claim_v0901_answers_updated',
      resource: 'claim',
      resourceId: claimId,
      details: { before, after },
    });
    return stateOf({ ...claim, v0901Answers: after });
  });
}

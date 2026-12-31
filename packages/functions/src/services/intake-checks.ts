/**
 * Intake checks of a GPR claim against the database (rules in
 * intake-check-rules.ts). They apply to claims with a row in
 * claims.intake_checks, which every claim gets when the client starts it;
 * claims started before migration 0118 have none and are left alone.
 *
 * Read on every call from the claim and its passport scan, never stored: a
 * corrected date or a new file settles a warning by itself.
 */

import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { isMissingTable } from '../utils/missing-table';
import {
  claimDocuments,
  claimsTable,
  resolveCaseType,
  type ClaimStepName,
} from '../drizzle/schema/claims';
import { intakeChecks } from '../drizzle/schema/intake-checks';
import { leads } from '../drizzle/schema/leads';
import { claimDocumentVersions } from '../drizzle/schema/client-requests';
import { auditLogs, documents, users } from '../drizzle/schema/shared';
import { logger } from '../utils/logger';
import { todayIso } from './client-updates/schedule';
import {
  intakeFindings,
  LOCAL_PENSION_ANSWERS,
  LOCAL_PENSION_COUNTRIES,
  localPensionMissingText,
  passportScan,
  staffNotes,
  v0901FromLocalPension,
  type IntakeFacts,
  type IntakeFinding,
  type LocalPensionAnswer,
  type PassportScan,
  type StaffNote,
} from './intake-check-rules';
import { countryIso } from './law-firm-pack';
import { GPR_ELIG_SIGNUP_TYPE } from './leads/gpr-eligibility';
import { OpsSettingsService } from './ops-settings';
import { extractPassportData } from './passport-ocr';
import type { Executor } from './staff-tasks/store';
import { isSurvivorClaim } from './survivor-claim';

/** What the checks read; a claims row and the service's Claim both fit. */
export interface IntakeClaim {
  id: string;
  caseType?: string | null;
  pensionType?: string | null;
  applicationId?: string | null;
  claimType: string | null;
  passportExpiryDate: string | null;
  currentAddressLine1: string | null;
  currentAddressLine2: string | null;
  currentCountry: string | null;
}

type IntakeRow = typeof intakeChecks.$inferSelect;

export class IntakeCheckError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409 | 422 = 422
  ) {
    super(message);
  }
}

/** A savepoint, so that a missing table does not end the transaction. */
async function whenMigrated<T>(
  exec: Executor,
  run: (tx: any) => Promise<T>
): Promise<T | null> {
  try {
    return await exec.transaction(run);
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    return null;
  }
}

/** With a new claim: from here on the checks apply to it. */
export async function startIntakeChecks(
  tx: Executor,
  claim: { id: string; caseType: string | null }
): Promise<void> {
  if (claim.caseType !== 'drv_refund') return;
  await whenMigrated(tx, (sp) =>
    sp
      .insert(intakeChecks)
      .values({ claimId: claim.id })
      .onConflictDoNothing({ target: intakeChecks.claimId })
  );
}

async function rowOf(
  claimId: string,
  exec: Executor
): Promise<IntakeRow | null> {
  const rows = await whenMigrated<IntakeRow[]>(exec, (tx) =>
    tx.select().from(intakeChecks).where(eq(intakeChecks.claimId, claimId))
  );
  return rows?.[0] ?? null;
}

async function passportScanOf(
  claimId: string,
  exec: Executor
): Promise<PassportScan> {
  const current: { ocrData: unknown }[] = await exec
    .select({ ocrData: documents.ocrData })
    .from(claimDocuments)
    .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
    .where(
      and(
        eq(claimDocuments.claimId, claimId),
        eq(claimDocuments.documentRole, 'passport')
      )
    )
    .orderBy(desc(claimDocuments.createdAt));
  const earlier = await whenMigrated<{ ocrData: unknown }[]>(exec, (tx) =>
    tx
      .select({ ocrData: documents.ocrData })
      .from(claimDocumentVersions)
      .innerJoin(documents, eq(documents.id, claimDocumentVersions.documentId))
      .where(
        and(
          eq(claimDocumentVersions.claimId, claimId),
          eq(claimDocumentVersions.documentRole, 'passport')
        )
      )
  );
  return passportScan(
    current.map((d) => d.ocrData),
    (earlier ?? []).map((d) => d.ocrData)
  );
}

/** The scan put on the claim as the client's passport is a national ID. */
export const passportIsNationalId = async (
  claimId: string,
  exec: Executor = db
): Promise<boolean> => (await passportScanOf(claimId, exec)).nationalId;

/**
 * Reads a passport that replaced the one of the order, as the upload in the
 * application does. After the file is saved, and never in its way: until it
 * is read, or when it cannot be, staff have a note (passport_unread).
 */
export async function readReplacedPassport(
  claimId: string,
  documentId: string,
  file: { buffer: Buffer; name: string; type: string }
): Promise<void> {
  try {
    if (!(await rowOf(claimId, db))) return;
    const ocr = await extractPassportData(file.buffer, file.name, file.type);
    if (!ocr.success || !ocr.data) return;
    await db
      .update(documents)
      .set({ ocrData: ocr.data })
      .where(and(eq(documents.id, documentId), isNull(documents.ocrData)));
  } catch (error) {
    logger.error('Replaced passport not read:', {
      claimId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/** The question for the country the claim names now. */
function localPensionOf(
  claim: Pick<IntakeClaim, 'claimType' | 'currentCountry'>,
  row: IntakeRow
): IntakeFacts['localPension'] {
  const country = countryIso(claim.currentCountry);
  if (
    !country ||
    !(country in LOCAL_PENSION_COUNTRIES) ||
    isSurvivorClaim(claim as never)
  )
    return null;
  return {
    country,
    // An answer about another country says nothing here.
    answer: row.localPensionCountry === country ? row.localPension : null,
  };
}

interface Intake {
  row: IntakeRow;
  facts: IntakeFacts;
  findings: IntakeFinding[];
}

/** Null: the checks do not apply to this claim. */
export async function intakeOf(
  claim: IntakeClaim,
  exec: Executor = db
): Promise<Intake | null> {
  if (resolveCaseType(claim as never) !== 'drv_refund') return null;
  const row = await rowOf(claim.id, exec);
  if (!row) return null;
  const facts: IntakeFacts = {
    scan: await passportScanOf(claim.id, exec),
    passportExpiryDate: claim.passportExpiryDate,
    addressLine1: claim.currentAddressLine1,
    addressLine2: claim.currentAddressLine2,
    localPension: localPensionOf(claim, row),
    today: todayIso(),
  };
  const modes = await OpsSettingsService.intakeChecks(exec);
  return { row, facts, findings: intakeFindings(facts, modes) };
}

/** Why the client cannot go on; `step` null: the whole application. */
export async function intakeStops(
  claim: IntakeClaim,
  step: ClaimStepName | null,
  exec: Executor = db
): Promise<string[]> {
  if (step && step !== 'passportUpload' && step !== 'currentAddress') return [];
  const intake = await intakeOf(claim, exec);
  if (!intake) return [];
  const out = intake.findings
    .filter((f) => f.mode === 'refuse' && (!step || f.step === step))
    .map((f) => `${f.title}. ${f.text}`);
  const question = intake.facts.localPension;
  if (question && !question.answer && step !== 'passportUpload')
    out.push(localPensionMissingText(question.country));
  return out;
}

/** For staff: what to look at before the approval, with a stable key. */
export async function intakeNotes(
  claim: IntakeClaim,
  exec: Executor = db
): Promise<StaffNote[]> {
  const intake = await intakeOf(claim, exec);
  return intake ? staffNotes(intake.facts, intake.findings) : [];
}

/**
 * With the submission: the answer goes to V0901 6.1 and 6.3. What staff set
 * on the claim before is kept; they can change it afterwards as always.
 */
export async function localPensionToV0901(
  tx: Executor,
  claim: IntakeClaim & {
    userId: string;
    v0901Answers: Record<string, boolean> | null;
  }
): Promise<void> {
  const intake = await intakeOf(claim, tx);
  const answers = v0901FromLocalPension(intake?.facts.localPension?.answer);
  if (!Object.keys(answers).length) return;
  await tx
    .update(claimsTable)
    .set({ v0901Answers: { ...answers, ...(claim.v0901Answers ?? {}) } })
    .where(eq(claimsTable.id, claim.id));
  await tx.insert(auditLogs).values({
    userId: claim.userId,
    action: 'claim_v0901_answers_from_intake',
    resource: 'claim',
    resourceId: claim.id,
    details: { ...intake!.facts.localPension, set: answers },
  });
}

// ----------------------------------------------------------- client account

async function ownClaim(claimId: string, userId: string, exec: Executor = db) {
  const [claim] = await exec
    .select()
    .from(claimsTable)
    .where(and(eq(claimsTable.id, claimId), eq(claimsTable.userId, userId)))
    .limit(1);
  if (!claim) throw new IntakeCheckError('Claim not found', 404);
  return claim as typeof claimsTable.$inferSelect;
}

/** The answer of the client's last eligibility check, to pre-select it. */
async function answerFromCheck(
  userId: string
): Promise<{ country: string; answer: LocalPensionAnswer } | null> {
  const [u] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const email = u?.email?.trim().toLowerCase();
  const [lead] = await db
    .select({ answers: leads.answers })
    .from(leads)
    .where(
      and(
        eq(leads.type, GPR_ELIG_SIGNUP_TYPE),
        or(
          eq(leads.userId, userId),
          email ? sql`lower(${leads.email}) = ${email}` : undefined
        )
      )
    )
    .orderBy(desc(leads.createdAt))
    .limit(1);
  const country = lead?.answers?.residence;
  const answer = lead?.answers?.localPension;
  return typeof country === 'string' &&
    country in LOCAL_PENSION_COUNTRIES &&
    LOCAL_PENSION_ANSWERS.includes(answer as LocalPensionAnswer)
    ? { country, answer: answer as LocalPensionAnswer }
    : null;
}

export interface IntakeView {
  /** False: the claim was started before the checks. */
  applies: boolean;
  warnings: Pick<IntakeFinding, 'key' | 'step' | 'mode' | 'title' | 'text'>[];
  /** Null: never asked on this claim. */
  localPension: {
    /** Countries of residence the question is asked for. */
    countries: string[];
    country: string | null;
    answer: LocalPensionAnswer | null;
    /** `answer` comes from the eligibility check and is not saved yet. */
    fromCheck: boolean;
  } | null;
}

export async function intakeView(
  claimId: string,
  userId: string
): Promise<IntakeView> {
  const claim = await ownClaim(claimId, userId);
  const intake = claim.status === 'draft' ? await intakeOf(claim) : null;
  if (!intake) return { applies: false, warnings: [], localPension: null };
  const saved = intake.row.localPension;
  const check =
    saved || isSurvivorClaim(claim) ? null : await answerFromCheck(userId);
  return {
    applies: true,
    warnings: intake.findings.map(({ key, step, mode, title, text }) => ({
      key,
      step,
      mode,
      title,
      text,
    })),
    localPension: isSurvivorClaim(claim)
      ? null
      : {
          countries: Object.keys(LOCAL_PENSION_COUNTRIES),
          country: saved
            ? intake.row.localPensionCountry
            : (check?.country ?? null),
          answer: saved ?? check?.answer ?? null,
          fromCheck: !saved && !!check,
        },
  };
}

/** The client's answer; only while the claim is a draft. */
export async function saveLocalPension(
  claimId: string,
  userId: string,
  input: { country: string; answer: LocalPensionAnswer }
): Promise<void> {
  await db.transaction(async (tx: any) => {
    const [claim] = await tx
      .select({ status: claimsTable.status })
      .from(claimsTable)
      .where(and(eq(claimsTable.id, claimId), eq(claimsTable.userId, userId)))
      .for('update');
    if (!claim) throw new IntakeCheckError('Claim not found', 404);
    if (claim.status !== 'draft')
      throw new IntakeCheckError('Cannot update a submitted claim', 409);
    const now = new Date();
    const saved = await whenMigrated<{ claimId: string }[]>(tx, (sp) =>
      sp
        .update(intakeChecks)
        .set({
          localPension: input.answer,
          localPensionCountry: input.country,
          answeredAt: now,
        })
        .where(eq(intakeChecks.claimId, claimId))
        .returning({ claimId: intakeChecks.claimId })
    );
    if (!saved?.length)
      throw new IntakeCheckError(
        'This question is not part of this application',
        409
      );
    await tx
      .update(claimsTable)
      .set({ lastCustomerActivityAt: now })
      .where(eq(claimsTable.id, claimId));
  });
}

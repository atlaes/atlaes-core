/**
 * When a letter has no complete translation, a German reader checks the
 * original (handover v1.2 ch. 05): one staff task per letter, and the
 * letter is not closed before.
 *
 * The rule is active once translation is turned on or a German reader is
 * named under Settings, and only for letters that came in since. Letters on
 * claims of other services and the client's copy of a decision (checked on
 * the claim) are not affected.
 *
 * Under the same rule the person who closes a letter confirms each page
 * without text as blank: the machine cannot tell blank from too faint.
 *
 * A setting that cannot be loaded lifts nothing: the check stays.
 *
 * A letter the platform gave up reading gets the same task in any case, so
 * that somebody looks at it; without the rule it holds nothing up.
 */

import { eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import { auditLogs } from '../../drizzle/schema/shared';
import {
  lawFirmLetters,
  type LetterNextStep,
} from '../../drizzle/schema/law-firm-letters';
import {
  letterTexts,
  type LetterTextRow,
  type OriginalOutcome,
} from '../../drizzle/schema/letter-texts';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { can, type StaffRole } from '../../utils/staff-roles';
import {
  OpsSettingsService,
  type LetterTranslationSetting,
} from '../ops-settings';
import { guarded } from '../staff-tasks/guarded';
import {
  lockTask,
  openForSource,
  setClosed,
  updateFacts,
  type Executor,
} from '../staff-tasks/store';
import { gprClaims, type LetterRow } from './filing';
import { isBlank, isReadable } from './read-facts';

export const originalKey = (letterId: string) => `letter_original:${letterId}`;

type TextState = Pick<
  LetterTextRow,
  'translationStatus' | 'originalOutcome' | 'originalCheckedAt'
>;

/** Understood: translated completely, or read by a German reader. */
export const isUnderstood = (t: TextState) =>
  t.originalOutcome === 'checked' || t.translationStatus === 'done';

export const isRuleActive = (s: LetterTranslationSetting) =>
  s.enabled || s.german_readers.length > 0;

/** The letter needs the check: by the rule now, and when it came in. */
export const isCheckRequired = (
  t: Pick<LetterTextRow, 'checkRequired'>,
  /** Null: not known now, so the check stays. */
  s: LetterTranslationSetting | null
) => t.checkRequired && (!s || isRuleActive(s));

/** Readings without a text before a person has to look (./translation.ts). */
export const MAX_READ_ATTEMPTS = 3;

const isGivenUp = (t: LetterTextRow) =>
  !t.pages &&
  t.translationStatus === 'failed' &&
  t.readAttempts >= MAX_READ_ATTEMPTS;

export const isWaiting = (t: TextState) =>
  t.translationStatus === 'waiting' || t.translationStatus === 'running';

const LEGIBLE_COPY =
  'Part of this letter could not be read, so a legible copy is needed. Ask the client for it, or have a German reader check the original again.';

/** Why a next step cannot close the letter; null: it can. */
export function closingBlock(
  t: TextState,
  action: LetterNextStep
): string | null {
  if (isUnderstood(t)) return null;
  if (t.originalOutcome === 'legible_copy')
    return action === 'notify_client' ? null : LEGIBLE_COPY;
  return isWaiting(t)
    ? 'The translation of this letter is not finished yet. Wait for it, or have a German reader check the original.'
    : 'This letter has no complete translation. A German reader has to check the original before it can be closed.';
}

/** Pages without text that nobody has judged by the original yet. */
export const pagesToConfirm = (
  t: Pick<LetterTextRow, 'pages' | 'originalOutcome'>
): number[] =>
  t.originalOutcome
    ? []
    : (t.pages ?? []).filter((p) => isBlank(p.text)).map((p) => p.page);

/** "A legible copy is needed", also when all the text there is, is translated. */
export const needsLegibleCopy = (
  t: Pick<
    LetterTextRow,
    'pages' | 'originalOutcome' | 'translationStatus' | 'originalCheckedAt'
  >
) =>
  t.originalOutcome === 'legible_copy' &&
  (!isUnderstood(t) || (t.pages ?? []).some((p) => isBlank(p.text)));

export interface Block {
  message: string;
  code: string;
}

/** The pages without text, after the check of the text itself. */
function blankBlock(
  t: LetterTextRow,
  action: LetterNextStep,
  confirmed: readonly number[]
): Block | null {
  if (needsLegibleCopy(t))
    return action === 'notify_client'
      ? null
      : { message: LEGIBLE_COPY, code: 'original_unchecked' };
  const missing = pagesToConfirm(t).filter((p) => !confirmed.includes(p));
  if (!missing.length) return null;
  const pages = `page${missing.length > 1 ? 's' : ''} ${missing.join(', ')}`;
  return {
    message: `No text was found on ${pages}: look at the scan and confirm that ${missing.length > 1 ? 'they are' : 'it is'} blank. If something stands there, have a German reader check the original.`,
    code: 'blank_pages_unconfirmed',
  };
}

export const textOf = (exec: Pick<typeof db, 'select'>, letterId: string) =>
  whenTableExists<LetterTextRow[]>(
    () =>
      exec.select().from(letterTexts).where(eq(letterTexts.letterId, letterId)),
    []
  ).then((rows) => rows[0] ?? null);

/** The rule covers this letter: GPR or not assigned, and worked here. */
export async function covered(
  l: Pick<LetterRow, 'channel' | 'claimId' | 'knownClaimId'>
): Promise<boolean> {
  if (l.channel === 'client_decision') return false;
  const claimId = l.claimId ?? l.knownClaimId;
  return !claimId || (await gprClaims([claimId])).size > 0;
}

/** For the next steps of a letter; null: nothing holds it up. */
export async function originalBlock(
  letter: LetterRow,
  action: LetterNextStep,
  /** Pages this person says are blank. */
  blankPages: readonly number[] = []
): Promise<Block | null> {
  const text = await textOf(db, letter.id);
  if (!text) return null;
  const setting = await OpsSettingsService.letterTranslationIfKnown();
  if (!isCheckRequired(text, setting) || !(await covered(letter))) return null;
  const unchecked = closingBlock(text, action);
  const block = unchecked
    ? { message: unchecked, code: 'original_unchecked' }
    : blankBlock(text, action, blankPages);
  return block && !setting
    ? {
        message: `${block.message} The setting for this check could not be loaded, so the check stays on. If it is turned off under Settings, try again in a minute.`,
        code: block.code,
      }
    : block;
}

const DISMISS_CHECK =
  'Read the original, or have a manager or a German reader named under Settings check it, and record the check on the letter. Then it can be dismissed.';

/** No page has a word or number, pictures without text included. */
const isUnread = (
  letter: Pick<LetterRow, 'ocrText'>,
  text: Pick<LetterTextRow, 'pages'> | null
): boolean =>
  text?.pages
    ? !text.pages.some((p) => isReadable(p.text))
    : !isReadable(letter.ocrText ?? '');

/**
 * Why a letter without a case cannot be dismissed yet; null: it can. What
 * nobody could read stays in the queue, also while the rule above is off:
 * it may be somebody's decision. A letter that was read can be dismissed as
 * unrelated; under the rule it has to be understood first. Pages without
 * text need no confirmation here as long as there is text on another one.
 * A letter from before texts were kept has no row: `recordOriginalCheck`
 * makes one when a person read it.
 */
export async function dismissBlock(letter: LetterRow): Promise<Block | null> {
  const text = await textOf(db, letter.id);
  if (text?.originalOutcome === 'checked') return null;
  if (!(await covered(letter))) return null;
  if (isUnread(letter, text))
    return {
      message: `No text could be read from this letter, so nobody knows yet whose it is. ${DISMISS_CHECK}`,
      code: 'original_unchecked',
    };
  if (!text) return null;
  const setting = await OpsSettingsService.letterTranslationIfKnown();
  if (!isCheckRequired(text, setting) || isUnderstood(text)) return null;
  return {
    message: `This letter has no complete translation. ${
      isWaiting(text) ? 'Wait for it, or: ' : ''
    }${DISMISS_CHECK}`,
    code: 'original_unchecked',
  };
}

/** The staff task follows the letter; safe to call at any time. */
export function syncOriginalTask(
  exec: Executor,
  letterId: string,
  by: { actorId: string | null; reason: string }
): Promise<void> {
  return guarded(exec, 'check of the original', { letterId }, async (tx) => {
    const [l]: LetterRow[] = await tx
      .select()
      .from(lawFirmLetters)
      .where(eq(lawFirmLetters.id, letterId))
      .limit(1);
    const text = l ? await textOf(tx, letterId) : null;
    const [found] = await tx
      .select({ id: staffTasks.id })
      .from(staffTasks)
      .where(eq(staffTasks.dedupeKey, originalKey(letterId)))
      .limit(1);
    const task = found ? await lockTask(tx, found.id) : null;
    const open =
      !!l && (l.status === 'needs_review' || l.nextStepStatus === 'pending');
    const inWork = open && l.status !== 'outside' && (await covered(l));
    const settled = !!text && (isUnderstood(text) || !!text.originalCheckedAt);
    const setting = await OpsSettingsService.letterTranslationIfKnown();
    const givenUp = !!text && isGivenUp(text);
    // Not known whether the rule is on: the task stays as it is.
    if (!setting && text?.checkRequired && !givenUp && inWork && !settled)
      return;
    const needed = !!text && (givenUp || isCheckRequired(text, setting));
    if (!text || !needed || !inWork || settled) {
      if (task?.status === 'open')
        await setClosed(
          tx,
          task,
          settled ? 'done' : 'cancelled',
          by.actorId,
          by.reason
        );
      return;
    }
    // A translation on its way decides: nothing opens or closes before.
    const claimId = l.claimId ?? l.knownClaimId;
    if (isWaiting(text)) {
      if (task?.status === 'open')
        await updateFacts(tx, task, by.actorId, { claimId }, by.reason);
      return;
    }
    await openForSource(tx, {
      type: 'letter_original',
      dedupeKey: originalKey(letterId),
      source: { type: 'letter_text', id: letterId },
      claimId,
      detail: isGivenUp(text)
        ? 'The letter could not be read by the platform.'
        : (WHY[text.translationStatus] ?? null),
      receivedAt: text.createdAt,
      rule: 'letter_without_translation',
      // One task per letter, and its clock never starts again.
      onClosed: 'old_clock',
      reopenReason: by.reason,
    });
  });
}

const WHY: Partial<Record<LetterTextRow['translationStatus'], string>> = {
  off: 'There is no translation: it is turned off.',
  failed: 'The letter could not be translated.',
  incomplete: 'The translation is not complete.',
};

/** Managers, and the people a manager named under Settings. */
export async function mayCheckOriginal(
  userId: string,
  role: StaffRole
): Promise<boolean> {
  if (can(role, 'settings.edit')) return true;
  const { german_readers } = await OpsSettingsService.letterTranslation();
  return can(role, 'cases.work') && german_readers.includes(userId);
}

export type CheckResult = 'saved' | 'no_text' | 'closed';

/**
 * A German reader read the original (`checked`), or says that part of it
 * is unreadable (`legible_copy`). Can be corrected while the letter is open.
 */
export async function recordOriginalCheck(
  letterId: string,
  input: { outcome: OriginalOutcome; note: string },
  actorId: string
): Promise<CheckResult> {
  return db.transaction(async (tx: any) => {
    const [l]: LetterRow[] = await tx
      .select()
      .from(lawFirmLetters)
      .where(eq(lawFirmLetters.id, letterId))
      .for('update');
    if (!l || (l.status !== 'needs_review' && l.nextStepStatus !== 'pending'))
      return 'closed';
    const now = new Date();
    // From before texts were kept, without a case and unread: the check gets
    // its row here. Given up, so that no reading and no task starts for it.
    if (!l.claimId && isUnread(l, null) && (await covered(l)))
      await tx
        .insert(letterTexts)
        .values({
          letterId,
          translationStatus: 'failed',
          readAttempts: MAX_READ_ATTEMPTS,
        })
        .onConflictDoNothing();
    const [row] = await tx
      .update(letterTexts)
      .set({
        originalOutcome: input.outcome,
        originalNote: input.note,
        originalCheckedBy: actorId,
        originalCheckedAt: now,
        updatedAt: now,
      })
      .where(eq(letterTexts.letterId, letterId))
      .returning({ id: letterTexts.letterId });
    if (!row) return 'no_text';
    await tx.insert(auditLogs).values({
      userId: actorId,
      action: 'drv_letter_original_checked',
      resource: 'law_firm_letter',
      resourceId: letterId,
      details: { outcome: input.outcome, note: input.note },
    });
    await syncOriginalTask(tx, letterId, {
      actorId,
      reason:
        input.outcome === 'checked'
          ? 'The original was checked'
          : 'A legible copy is needed',
    });
    return 'saved';
  });
}

/** The text rows of these letters; none before the migration. */
export async function textsOf(
  letterIds: string[]
): Promise<Map<string, LetterTextRow>> {
  if (!letterIds.length) return new Map();
  const rows = await whenTableExists<LetterTextRow[]>(
    () =>
      db
        .select()
        .from(letterTexts)
        .where(inArray(letterTexts.letterId, letterIds)),
    []
  );
  return new Map(rows.map((r) => [r.letterId, r]));
}

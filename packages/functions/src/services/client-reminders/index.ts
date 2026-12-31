/**
 * Reminders for what a client owes, for any kind of request (handover v1.2
 * ch. 03; to-dos 47 and 48, made to serve 85 too).
 *
 *   ./kinds.ts        the sequences; add one there
 *   ./items.ts        what is owed, next to what is stored about it
 *   ./follow-up.ts    the staff task at the end
 *   ./client.ts       "I need help" and "I need more time" of the A1002
 *   ./staff.ts        the card on the claim page
 *   utils/client-reminder-rules.ts   when something is due
 *
 * Off until a manager sets a start date per sequence; what fell due before
 * that day is never sent.
 */
import { and, eq, isNull, lte, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import {
  coveredSteps,
  dueStep,
  followUpDue,
  isQuiet,
} from '../../utils/client-reminder-rules';
import { berlinDay } from '../../utils/identity-window-rules';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  clientReminderItems,
  clientReminderMessageItems,
  clientReminderMessages,
} from '../../drizzle/schema/document-reminders';
import { sendGprMail } from '../client-mails/gpr-mail';
import { onHold } from '../identity-window';
import { invitationAddress } from '../identity-window/state';
import type { IsoDate } from '../payout-flow/deadlines';
import { syncReminderTasks } from './follow-up';
import { refreshItems, stateOf } from './items';
import { REMINDER_KINDS } from './kinds';
import type { ClaimRow, ReminderConfig, ReminderKind } from './types';

export interface ReminderRun {
  due: number;
  sent: number;
  failed: number;
  /** Staff tasks opened. */
  followUps: number;
}

type Saved = Awaited<ReturnType<typeof refreshItems>>;

/** The staff task: marked once, so a second run opens nothing. */
async function followUp(
  kind: ReminderKind,
  config: ReminderConfig,
  claimId: string,
  items: Saved,
  now: Date,
  today: IsoDate
): Promise<number> {
  const due = items.filter(
    (i) =>
      // Somebody is on it already.
      !i.owed.helpTaskOpen &&
      followUpDue(config.plan(i.owed), stateOf(i), config.startsOn, today)
  );
  const again = items.filter(
    (i) =>
      i.row.followUpDoneAt &&
      i.row.followUpAgainOn &&
      i.row.followUpAgainOn <= today &&
      !isQuiet(stateOf(i), today)
  );
  if (!due.length && !again.length) return 0;
  return db.transaction(async (tx: any) => {
    let opened = 0;
    for (const item of due) {
      const [mine] = await tx
        .update(clientReminderItems)
        .set({ followUpAt: now, updatedAt: now })
        .where(
          and(
            eq(clientReminderItems.id, item.row.id),
            isNull(clientReminderItems.followUpAt)
          )
        )
        .returning({ id: clientReminderItems.id });
      if (mine) opened++;
    }
    for (const item of again) {
      const [mine] = await tx
        .update(clientReminderItems)
        .set({
          followUpAt: now,
          followUpDoneAt: null,
          followUpDoneBy: null,
          followUpAgainOn: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(clientReminderItems.id, item.row.id),
            lte(clientReminderItems.followUpAgainOn, today)
          )
        )
        .returning({ id: clientReminderItems.id });
      if (mine) opened++;
    }
    if (opened)
      await syncReminderTasks(tx, claimId, {
        actorId: null,
        reason: 'The client still owes this',
        now,
      });
    return opened ? 1 : 0;
  });
}

/**
 * At most one e-mail per claim and sequence a day, with everything still
 * owed. Written down first, so two runs at once send one; a failed one is
 * taken back and tried on the next day.
 */
async function remind(
  kind: ReminderKind,
  config: ReminderConfig,
  claim: ClaimRow,
  items: Saved,
  now: Date,
  today: IsoDate
): Promise<'none' | 'sent' | 'failed'> {
  const listed = items
    .filter((i) => i.owed.mailable && !stateOf(i).followedUp)
    .filter((i) => !isQuiet(stateOf(i), today))
    .map((i) => {
      const plan = config.plan(i.owed);
      const step = dueStep(plan, stateOf(i), config.startsOn, today);
      return {
        ...i,
        step,
        place: step ? plan.steps.findIndex((s) => s.key === step.key) : -1,
        covered: coveredSteps(
          plan,
          stateOf(i),
          config.startsOn,
          today,
          kind.coversDays
        ),
      };
    });
  // One text per day: that of the item furthest along; a plan without its
  // first step still counts by the step's key.
  const lead = listed
    .filter((i) => i.step)
    .sort(
      (a, b) => b.place - a.place || b.step!.key.localeCompare(a.step!.key)
    )[0];
  if (!lead) return 'none';
  const to = await invitationAddress(claim.id);
  if (!to) return 'none';
  const { variant, mail } = await kind.mail({
    claim,
    stepKey: lead.step!.key,
    items: listed.map((i) => i.owed),
  });

  const messageId: string | null = await db.transaction(async (tx: any) => {
    const [message] = await tx
      .insert(clientReminderMessages)
      .values({
        claimId: claim.id,
        kind: kind.key,
        sentOn: today,
        variant,
        copyVersion: kind.copyVersion,
      })
      .onConflictDoNothing()
      .returning({ id: clientReminderMessages.id });
    if (!message) return null;
    await tx
      .insert(clientReminderMessageItems)
      .values(
        listed.flatMap((i) =>
          [...(i.step ? [i.step] : []), ...i.covered].map((s) => ({
            messageId: message.id,
            itemId: i.row.id,
            stepKey: s.key,
          }))
        )
      )
      .onConflictDoNothing();
    return message.id;
  });
  if (!messageId) return 'none';
  const ok = await sendGprMail(to, mail).catch(() => false);
  if (ok)
    await db
      .update(clientReminderMessages)
      .set({ sentAt: new Date() })
      .where(eq(clientReminderMessages.id, messageId));
  else
    await db
      .delete(clientReminderMessages)
      .where(eq(clientReminderMessages.id, messageId));
  return ok ? 'sent' : 'failed';
}

/** Everything is read again here, just before it is used. */
async function runClaim(
  kind: ReminderKind,
  config: ReminderConfig,
  claimId: string,
  now: Date,
  result: ReminderRun
): Promise<void> {
  const today = berlinDay(now);
  const items = await refreshItems(kind, claimId, now, today);
  if (!items.length) return;
  const [claim] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  // Neither an e-mail nor a task while the case is held: a later run looks
  // again.
  if (!claim || (await onHold(claim, today))) return;
  result.followUps += await followUp(kind, config, claimId, items, now, today);
  // A pause of an open task began or ended.
  if (items.some((i) => i.row.followUpAt || i.row.helpAskedAt))
    await syncReminderTasks(db, claimId, {
      actorId: null,
      reason: 'The client still owes this',
      now,
    });
  const outcome = await remind(kind, config, claim, items, now, today);
  if (outcome === 'none') return;
  result.due++;
  result[outcome]++;
}

/** Claims with something stored as owed: it may be settled by now. */
async function claimsWithItems(kind: string): Promise<string[]> {
  const rows: { claimId: string }[] = await db
    .selectDistinct({ claimId: clientReminderItems.claimId })
    .from(clientReminderItems)
    .where(
      and(
        eq(clientReminderItems.kind, kind),
        sql`${clientReminderItems.inactiveSince} is null`
      )
    );
  return rows.map((r) => r.claimId);
}

/** Once a day; a second run on the same day does nothing more. */
export async function runDocumentReminders(
  now = new Date(),
  /** For tests: only these claims. */
  only?: readonly string[]
): Promise<ReminderRun> {
  const result: ReminderRun = { due: 0, sent: 0, failed: 0, followUps: 0 };
  for (const kind of REMINDER_KINDS) {
    const config = await kind.config();
    if (!config.startsOn) continue;
    const claimIds = new Set([
      ...(await kind.collect(now)).map((i) => i.claimId),
      ...(await claimsWithItems(kind.key)),
    ]);
    for (const claimId of claimIds) {
      if (only && !only.includes(claimId)) continue;
      try {
        await runClaim(kind, config, claimId, now, result);
      } catch (error) {
        result.failed++;
        result.due++;
        logger.error('Document reminder failed', {
          claimId,
          kind: kind.key,
          ...toErrorMeta(error),
        });
      }
    }
  }
  return result;
}

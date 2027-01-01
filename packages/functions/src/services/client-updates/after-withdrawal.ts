/**
 * What waits while a contract withdrawal is undecided, and what follows when
 * a manager records it as not effective (`onWithdrawalNotEffective`). The
 * schedule goes on from today: at most one update is prepared, and whatever
 * it leaves out is named in one staff task.
 */

import { and, asc, eq, gte, isNull, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { contractWithdrawals } from '../../drizzle/schema/claims';
import {
  clientContactLog,
  clientUpdateTasks,
  type ClientUpdateTemplate,
} from '../../drizzle/schema/client-updates';
import { documentDispatches } from '../../drizzle/schema/document-dispatches';
import { officeCallLog } from '../../drizzle/schema/office-calls';
import { taskDueDate } from '../../utils/staff-tasks';
import { clientServiceOwner } from '../office-calls/client-proposal';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin } from '../payout-flow/deadlines';
import { insertTask } from '../staff-tasks/store';
import {
  draftProblem,
  templateProblem,
  type TemplateFacts,
} from './applicable-templates';
import type { ClaimCaseRow } from './case-columns';
import { formatLongDate, type IsoDate } from './schedule';
import { outdatedReason } from './scheduled-choice';
import { staleDates } from './send-checks';
import { isRoutineAcknowledgement, selectContactTemplate } from './templates';

export interface WaitingNews {
  contact: typeof clientContactLog.$inferSelect;
  template: ClientUpdateTemplate;
  /** Logged by the callers, with their own sentence for the client. */
  call: boolean;
}

/**
 * News from the pension office that came after the withdrawal and has no
 * draft, the oldest first. Without an entry a later one corrects, and one
 * of a forwarding that was taken back.
 */
export async function waitingNews(claimId: string): Promise<WaitingNews[]> {
  const rows: {
    contact: typeof clientContactLog.$inferSelect;
    callId: string | null;
    choice: string | null;
    told: string | null;
  }[] = await db
    .select({
      contact: clientContactLog,
      callId: officeCallLog.contactId,
      choice: officeCallLog.clientUpdate,
      told: officeCallLog.toldInTaskId,
    })
    .from(clientContactLog)
    .innerJoin(
      contractWithdrawals,
      eq(contractWithdrawals.claimId, clientContactLog.claimId)
    )
    .leftJoin(officeCallLog, eq(officeCallLog.contactId, clientContactLog.id))
    .where(
      and(
        eq(clientContactLog.claimId, claimId),
        gte(clientContactLog.createdAt, contractWithdrawals.createdAt),
        isNull(clientContactLog.draftTaskId),
        sql`not exists (select 1 from ${officeCallLog} as later where later.corrects_contact_id = ${clientContactLog.id})`,
        sql`not exists (select 1 from ${documentDispatches} as d where d.contact_log_id = ${clientContactLog.id} and d.voided_at is not null)`
      )
    )
    .orderBy(
      asc(clientContactLog.contactDate),
      asc(clientContactLog.createdAt)
    );
  return rows.flatMap(({ contact, callId, choice, told }) => {
    const template = callId
      ? choice === 'now' && !told
        ? contact.channel === 'phone'
          ? 'M3A'
          : 'M4'
        : null
      : selectContactTemplate({
          type: contact.type,
          channel: contact.channel,
          updateWarranted: contact.updateWarranted,
          infoRequestSource: contact.infoRequestSource,
        } as Parameters<typeof selectContactTemplate>[0]);
    return template ? [{ contact, template, call: !!callId }] : [];
  });
}

/** The client has to act, or learns what we answer for them. */
const ASKS: ClientUpdateTemplate[] = ['E2A', 'OB_ORIGINALS', 'E2B'];

/**
 * Which news gets its draft now: one update (what the office asked for
 * first, else the newest) and one receipt for forwarded documents, which may
 * stand beside it.
 */
export function newsToDraft(news: WaitingNews[], facts: TemplateFacts) {
  const usable = news.filter(
    (n) =>
      !n.contact.uncertain &&
      // A call says itself what it rests on.
      (n.call || !draftProblem(n.template, facts))
  );
  const receipt = usable
    .filter((n) => isRoutineAcknowledgement(n.template))
    .at(-1);
  const updates = usable.filter((n) => !isRoutineAcknowledgement(n.template));
  const update =
    updates.filter((n) => ASKS.includes(n.template)).at(-1) ?? updates.at(-1);
  return { update: update ?? null, receipt: receipt ?? null };
}

/** Why an open draft no longer fits today; null: it does. */
export function whyOutOfDate(
  draft: typeof clientUpdateTasks.$inferSelect,
  facts: TemplateFacts,
  action: { date: IsoDate } | null
): string | null {
  const template = draft.templateKey as ClientUpdateTemplate;
  const body = draft.draftBody ?? '';
  const misfit =
    template === 'M0'
      ? templateProblem(template, { ...facts, decisionWaiting: false })
      : draftProblem(template, facts);
  if (misfit) return `The text no longer fits: ${misfit}.`;
  const outdated = outdatedReason(
    {
      templateKey: draft.templateKey,
      body,
      statedAction: draft.variables?.actionDate ?? undefined,
    },
    facts,
    action
  );
  if (outdated) return outdated.reason;
  const [stale] = staleDates(body, facts.today);
  return stale ? `The text still announces ${stale}, which has passed.` : null;
}

/** One line for staff about news that has no draft. */
export const newsLine = (n: WaitingNews): string =>
  `${formatLongDate(n.contact.contactDate)}: ${n.contact.outcome}${n.contact.uncertain ? ' (marked as uncertain)' : ''}`;

/** One task for everything that needs a person; none when nothing does. */
export async function askStaffAfterWithdrawal(
  row: ClaimCaseRow,
  open: { drafts: string[]; news: WaitingNews[] },
  actorId: string
): Promise<void> {
  if (!open.drafts.length && !open.news.length) return;
  const detail = [
    'The withdrawal was recorded as not effective, so the client updates go on. Nothing was sent.',
    ...(open.drafts.length
      ? [
          'These drafts were changed by hand, so their text was kept, but they are out of date. Correct or discard them under "Client e-mails" on the claim page:',
          ...open.drafts.map((d) => `- ${d}`),
        ]
      : []),
    ...(open.news.length
      ? [
          'This news from the pension office came during the withdrawal and has no draft of its own. Tell the client in the next update, if they need to know:',
          ...open.news.map((n) => `- ${newsLine(n)}`),
        ]
      : []),
  ].join('\n');
  await db.transaction(async (tx: any) => {
    const { closures } = await OpsSettingsService.forStaffTasks(tx);
    await insertTask(tx, {
      claimId: row.id,
      type: 'customer_update',
      title: 'Check the client updates after the withdrawal',
      detail,
      ownerId: await clientServiceOwner(tx, row, actorId),
      dueDate: taskDueDate('customer_update', todayBerlin(), closures, 0),
      dedupeKey: `after_withdrawal:${row.id}`,
      createdBy: actorId,
      rule: 'withdrawal_not_effective',
    });
  });
}

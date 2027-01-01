/**
 * Other documents for the first application: what staff asked the client
 * for before the claim is filed. Days 3, 7 and 14, staff task on day 21
 * (to-do 48).
 *
 * Not here, each has its own path: the A1002, corrections of the ATLAES
 * check, what the pension office wants (a letter or an office deadline
 * behind it) and anything asked for once the claim is filed.
 */
import { and, desc, eq, inArray, isNull, notExists, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { OFFICE_REQUEST_KIND } from '../../utils/client-due-date-rules';
import { planAfterDays } from '../../utils/client-reminder-rules';
import { berlinDay } from '../../utils/identity-window-rules';
import { whenTableExists } from '../../utils/missing-table';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  clientRequestEvents,
  clientRequests,
  type ClientRequestRow,
} from '../../drizzle/schema/client-requests';
import { clientReminderItems } from '../../drizzle/schema/document-reminders';
import { endedState } from '../claim-ended';
import { DOCUMENT_ROLE_LABELS } from '../claim-review-rules';
import { pageUrl } from '../client-mails/gpr-mail';
import { OpsSettingsService } from '../ops-settings';
import type { Executor } from '../staff-tasks/store';
import { A1002_ROLE } from './a1002';
import { documentsMail, DOCUMENT_REMINDER_COPY_VERSION } from './copy';
import { mayBeReminded } from './request-kinds';
import { notFiled } from './stops';
import type { ReminderKind } from './types';

/** A request opened again is a new one for the reminders: staff asked. */
export const subjectOf = (r: Pick<ClientRequestRow, 'id' | 'round'>) =>
  `request:${r.id}:${r.round}`;

const LABEL_MAX = 120;
export function labelOf(
  r: Pick<ClientRequestRow, 'title' | 'documentRole' | 'text'>
): string {
  const role =
    r.documentRole &&
    (DOCUMENT_ROLE_LABELS as Record<string, string>)[r.documentRole];
  const label = r.title?.trim() || role || r.text.trim().split('\n')[0];
  return label.length > LABEL_MAX
    ? `${label.slice(0, LABEL_MAX - 1).trimEnd()}…`
    : label;
}

/** Requests of this sequence; the others are in ./office-requests.ts. */
export const evidenceRequests = (
  exec: Pick<Executor, 'select'>,
  claimId?: string
): Promise<ClientRequestRow[]> =>
  exec
    .select({ request: clientRequests })
    .from(clientRequests)
    .innerJoin(claimsTable, eq(claimsTable.id, clientRequests.claimId))
    .where(
      and(
        claimId ? eq(clientRequests.claimId, claimId) : undefined,
        eq(clientRequests.kind, 'evidence'),
        eq(clientRequests.state, 'open'),
        isNull(clientRequests.letterId),
        isNull(clientRequests.officeDeadline),
        sql`${clientRequests.documentRole} is distinct from ${A1002_ROLE}`,
        eq(claimsTable.caseType, 'drv_refund'),
        inArray(claimsTable.status, ['submitted', 'processing']),
        sql`${endedState} is null`,
        notFiled,
        // Never in two sequences: with an office deadline once, it stays there.
        notExists(
          exec
            .select({ id: clientReminderItems.id })
            .from(clientReminderItems)
            .where(
              and(
                eq(clientReminderItems.requestId, clientRequests.id),
                eq(clientReminderItems.kind, OFFICE_REQUEST_KIND)
              )
            )
        )
      )
    )
    .orderBy(clientRequests.createdAt)
    .then((rows: { request: ClientRequestRow }[]) =>
      rows.map((r) => r.request)
    );

export const evidenceKind: ReminderKind = {
  key: 'evidence',
  label: 'Other documents for the application',
  taskTitle: 'Follow up on incomplete application: documents',
  copyVersion: DOCUMENT_REMINDER_COPY_VERSION,
  // Documents asked for on days close together share their e-mails.
  coversDays: 2,

  async config() {
    const { evidence } = await OpsSettingsService.documentReminders();
    return {
      startsOn: evidence.startsOn,
      plan: (item) => planAfterDays(item.dayZero, evidence),
    };
  },

  async collect(_now, claimId) {
    const rows = await whenTableExists(() => evidenceRequests(db, claimId), []);
    if (!rows.length) return [];
    const asked: { requestId: string; round: number; at: Date }[] = await db
      .select({
        requestId: clientRequestEvents.requestId,
        round: clientRequestEvents.round,
        at: clientRequestEvents.createdAt,
      })
      .from(clientRequestEvents)
      .where(
        and(
          inArray(
            clientRequestEvents.requestId,
            rows.map((r) => r.id)
          ),
          inArray(clientRequestEvents.action, ['opened', 'reopened'])
        )
      )
      .orderBy(desc(clientRequestEvents.createdAt));
    return rows.map((r) => ({
      claimId: r.claimId,
      subjectKey: subjectOf(r),
      requestId: r.id,
      dayZero: berlinDay(
        asked.find((e) => e.requestId === r.id && e.round === r.round)?.at ??
          r.createdAt
      ),
      label: labelOf(r),
      // Asked for again: what is wrong with what came back.
      guidance: r.reopenReason ?? r.text,
      // The e-mail asks for an upload: not for an answer or a signature.
      mailable:
        mayBeReminded(r) && (r.accepts === 'files' || r.accepts === 'both'),
      expectedDate: r.expectedDate,
      helpTaskOpen: !!r.helpAskedAt,
      dueDate: r.dueDate,
    }));
  },

  owed: async (exec, claimId) =>
    (await evidenceRequests(exec, claimId)).map(subjectOf),

  async mail({ claim, stepKey, items }) {
    return {
      variant: stepKey,
      mail: documentsMail(stepKey, {
        firstName: claim.firstName,
        items,
        // Signed out, they sign in first.
        url: pageUrl(
          items.length === 1
            ? `/account/tasks/${items[0].requestId}`
            : '/account/open-items'
        ),
      }),
    };
  },
};

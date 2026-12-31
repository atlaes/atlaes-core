/**
 * The certified A1002 of an order: days 7, 14 and 28 after the client could
 * first prepare it, staff task on day 35 (to-do 47).
 *
 *   ordered, nothing to wait for   the day of the order
 *   ordered early                  the invitation, or the client's own answer
 *                                  to "Has anything changed?"; after a later
 *                                  filing date the day the step opens again
 *   reported change                the day staff finished checking it
 */
import { and, eq, inArray, notExists, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  berlinDay,
  opensOn,
  type IdentityFacts,
} from '../../utils/identity-window-rules';
import { planAfterDays } from '../../utils/client-reminder-rules';
import { claimDocuments, claimsTable } from '../../drizzle/schema/claims';
import { refundOrders } from '../../drizzle/schema/refund-orders';
import { claimUrl } from '../client-mails/gpr-mail';
import { ACTIVE_STATES } from '../client-requests/rules';
import { clientRequests } from '../../drizzle/schema/client-requests';
import { clientA1002Data } from '../drv-pack/client-a1002';
import { identityStepState } from '../identity-window/state';
import { OpsSettingsService } from '../ops-settings';
import { missingPapersOf, ORDER_FIRST } from '../orders';
import type { IsoDate } from '../payout-flow/deadlines';
import { a1002Mail, DOCUMENT_REMINDER_COPY_VERSION } from './copy';
import { a1002Evidence } from './deliveries';
import type { ClaimRow, OwedItem, ReminderKind } from './types';

export const A1002_ROLE = 'certified_id_form';
export const A1002_SUBJECT = 'a1002';
const ONGOING = ['submitted', 'processing'];

/** Null: an early order the client has not been asked about yet. */
export function a1002DayZero(
  facts: Pick<IdentityFacts, 'today' | 'windowDays' | 'fileFrom' | 'window'>,
  placedOn: IsoDate
): IsoDate | null {
  const w = facts.window;
  const days: IsoDate[] = [];
  if (w?.waited) {
    const asked = [w.invitedAt, w.answeredAt]
      .flatMap((at) => (at ? [berlinDay(at)] : []))
      .sort()[0];
    if (!asked) return null;
    days.push(asked);
    if (facts.fileFrom) {
      const opened = opensOn(facts.fileFrom, facts.windowDays);
      if (opened <= facts.today) days.push(opened);
    }
  } else days.push(placedOn);
  if (w?.changes && w.checkedAt) days.push(berlinDay(w.checkedAt));
  return days.sort()[days.length - 1];
}

/** With staff, or asked for again as a correction: that has its own path. */
const askedElsewhere = (claimId: typeof claimsTable.id) =>
  db
    .select({ id: clientRequests.id })
    .from(clientRequests)
    .where(
      and(
        eq(clientRequests.claimId, claimId),
        eq(clientRequests.documentRole, A1002_ROLE),
        inArray(clientRequests.state, [...ACTIVE_STATES]),
        sql`(${clientRequests.kind} = 'correction' or ${clientRequests.state} = 'received')`
      )
    );

/** Null: the step is not open, or nobody asked the client yet. */
async function owedBy(
  claim: ClaimRow,
  placedAt: Date | null,
  now: Date
): Promise<OwedItem | null> {
  const state = await identityStepState(claim, now);
  if (state?.phase !== 'open' && state?.phase !== 'questions') return null;
  const ordered = placedAt ?? claim.submittedAt;
  const dayZero = ordered && a1002DayZero(state.facts, berlinDay(ordered));
  if (!dayZero) return null;
  return {
    claimId: claim.id,
    subjectKey: A1002_SUBJECT,
    requestId: null,
    dayZero,
    label: 'Identity confirmation (form A1002)',
    guidance: null,
    mailable: true,
  };
}

export const a1002Kind: ReminderKind = {
  key: 'a1002',
  label: 'Identity confirmation (A1002)',
  taskTitle: 'Follow up on incomplete application: identity confirmation',
  copyVersion: DOCUMENT_REMINDER_COPY_VERSION,
  coversDays: 0,

  async config() {
    const { a1002 } = await OpsSettingsService.documentReminders();
    return {
      startsOn: a1002.startsOn,
      plan: (item) => planAfterDays(item.dayZero, a1002),
    };
  },

  async collect(now, claimId, skip) {
    const rows: { claim: ClaimRow; placedAt: Date | null }[] = await db
      .select({ claim: claimsTable, placedAt: refundOrders.placedAt })
      .from(claimsTable)
      .leftJoin(refundOrders, eq(refundOrders.claimId, claimsTable.id))
      .where(
        and(
          claimId ? eq(claimsTable.id, claimId) : undefined,
          eq(claimsTable.caseType, 'drv_refund'),
          eq(claimsTable.orderFlow, ORDER_FIRST),
          inArray(claimsTable.status, ONGOING),
          notExists(
            db
              .select({ id: claimDocuments.id })
              .from(claimDocuments)
              .where(
                and(
                  eq(claimDocuments.claimId, claimsTable.id),
                  eq(claimDocuments.documentRole, A1002_ROLE)
                )
              )
          ),
          notExists(askedElsewhere(claimsTable.id))
        )
      );
    const items: OwedItem[] = [];
    for (const { claim, placedAt } of rows)
      try {
        const item = await owedBy(claim, placedAt, now);
        if (item) items.push(item);
      } catch (error) {
        if (!skip) throw error;
        skip(claim.id, error);
      }
    return items;
  },

  async owed(exec, claimId) {
    const [claim] = await exec
      .select({
        id: claimsTable.id,
        status: claimsTable.status,
        orderFlow: claimsTable.orderFlow,
      })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!claim || !ONGOING.includes(claim.status ?? '')) return [];
    const missing = await missingPapersOf(claim, exec);
    return missing.includes(A1002_ROLE) ? [A1002_SUBJECT] : [];
  },

  async mail({ claim, stepKey }) {
    const evidence = await a1002Evidence(claim, clientA1002Data(claim).data);
    return {
      variant: stepKey === 'r3' ? stepKey : `${stepKey}:${evidence}`,
      mail: a1002Mail(stepKey, {
        firstName: claim.firstName,
        url: claimUrl(claim.id),
        evidence,
      }),
    };
  },
};

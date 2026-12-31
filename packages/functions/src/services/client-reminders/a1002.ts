/**
 * The certified A1002 of an order: days 7, 14 and 28 after the client could
 * first prepare it, staff task on day 35 (to-do 47).
 *
 *   ordered, nothing to wait for   the day of the order
 *   ordered early                  the invitation, or the client's own answer
 *                                  to "Has anything changed?"; after a later
 *                                  filing date the day the step opens again
 *   reported change                the day staff finished checking it
 *   ordered early, never invited   the day the step opened; no e-mail, only
 *                                  the staff task
 */
import { and, eq, inArray, notExists, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  berlinDay,
  identityPhase,
  openedBefore,
  opensOn,
  type IdentityFacts,
  type IdentityPhase,
} from '../../utils/identity-window-rules';
import { planAfterDays } from '../../utils/client-reminder-rules';
import { claimDocuments, claimsTable } from '../../drizzle/schema/claims';
import { refundOrders } from '../../drizzle/schema/refund-orders';
import { claimUrl } from '../client-mails/gpr-mail';
import { ACTIVE_STATES } from '../client-requests/rules';
import { clientRequests } from '../../drizzle/schema/client-requests';
import { clientA1002DataOf } from '../drv-pack/client-a1002';
import { identityFacts, identityStepState } from '../identity-window/state';
import { OpsSettingsService } from '../ops-settings';
import { missingPapersOf, ORDER_FIRST } from '../orders';
import type { IsoDate } from '../payout-flow/deadlines';
import { a1002Mail, DOCUMENT_REMINDER_COPY_VERSION } from './copy';
import { a1002Evidence } from './deliveries';
import { notFiled } from './stops';
import type { ClaimRow, OwedItem, ReminderKind } from './types';

export const A1002_ROLE = 'certified_id_form';
export const A1002_SUBJECT = 'a1002';
const ONGOING = ['submitted', 'processing'];

/**
 * Null: an early order the client has not been asked about yet. A step that
 * was opened keeps its day when only the number of days in the settings
 * changes, as the step itself stays open.
 */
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
    if (facts.fileFrom && !openedBefore(facts, w)) {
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

const LABEL = 'Identity confirmation (form A1002)';
/** The client can act: not while the order waits or a change is checked. */
const isOpen = (phase: IdentityPhase | undefined) =>
  phase === 'open' || phase === 'questions';

/** Null: the step is not open. */
async function owedBy(
  claim: ClaimRow,
  placedAt: Date | null,
  now: Date
): Promise<OwedItem | null> {
  const state = await identityStepState(claim, now);
  const ordered = placedAt ?? claim.submittedAt;
  if (!state || !isOpen(state.phase) || !ordered) return null;
  const { facts } = state;
  const placedOn = berlinDay(ordered);
  const asked = a1002DayZero(facts, placedOn);
  return {
    claimId: claim.id,
    subjectKey: A1002_SUBJECT,
    requestId: null,
    dayZero:
      asked ??
      (facts.fileFrom ? opensOn(facts.fileFrom, facts.windowDays) : placedOn),
    label: asked ? LABEL : `${LABEL}, client not invited yet`,
    guidance: null,
    // Never told that the step is open: nothing to remind them of.
    mailable: !!asked,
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
          notFiled,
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

  async owed(exec, claimId, now) {
    const [claim] = await exec
      .select({
        id: claimsTable.id,
        status: claimsTable.status,
        orderFlow: claimsTable.orderFlow,
      })
      .from(claimsTable)
      .where(and(eq(claimsTable.id, claimId), notFiled))
      .limit(1);
    if (!claim || !ONGOING.includes(claim.status ?? '')) return [];
    const missing = await missingPapersOf(claim, exec);
    if (!missing.includes(A1002_ROLE)) return [];
    const facts = await identityFacts(claimId, now, exec);
    return !facts || isOpen(identityPhase(facts)) ? [A1002_SUBJECT] : [];
  },

  async mail({ claim, stepKey }) {
    const evidence = await a1002Evidence(
      claim,
      (await clientA1002DataOf(claim)).data
    );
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

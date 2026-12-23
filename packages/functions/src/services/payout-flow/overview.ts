/**
 * Payments overview for customer service (payout handover v1.6, §4 H01).
 *
 * Every signed GPR payout, including held ones and those outside today's
 * law-firm queue: net EUR, signature date, method, destination (masked),
 * actual dates, split progress, next action, owner and alert reason.
 * Three counters, recalculated from the rows: Open payouts, Needs
 * attention, Expected today (an actual arrival estimate for today; the
 * general timing range never counts). Read-only; staff act on the payout.
 */

import { and, eq, inArray, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  payoutReleases,
  type PayoutAccount,
} from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { claimCase } from '../client-updates/case-columns';
import { clientTransfer } from '../payout-queue/lines';
import { PAYOUT_TASK_LABELS } from '../payout-emails';
import type { PayoutTaskKind } from '../../drizzle/schema/payout-emails';
import { OpsSettingsService } from '../ops-settings';
import { businessDaysElapsed, type Closures } from '../working-days';
import { readinessGated } from './readiness';
import { todayBerlin, type IsoDate } from './deadlines';
import { PayoutSummaryService, countryName, maskedAccount } from './summary';
import { PayoutMissingService, type Investigation } from './missing-payment';

export type OverviewStatus =
  | 'on_hold'
  | 'preparing'
  | 'part_sent'
  | 'funding'
  | 'in_transit'
  | 'not_received'
  | 'received';

export const OVERVIEW_STATUS_LABELS: Record<OverviewStatus, string> = {
  on_hold: 'On hold',
  preparing: 'Preparing',
  part_sent: 'First transfer sent',
  funding: 'Funding sent to SummitFX',
  in_transit: 'In transit',
  not_received: 'Not received',
  received: 'Received',
};

export interface OverviewRow {
  claimId: string;
  releaseId: string;
  /** Internal payout ID shown to staff: the first 8 characters. */
  payoutId: string;
  clientName: string;
  netEur: number;
  signedAt: string | null;
  method: 'SEPA' | 'SWIFT' | 'FX';
  currency: string | null;
  destination: string;
  sentOn: IsoDate | null;
  fundedOn: IsoDate | null;
  expectedArrival: IsoDate | null;
  receivedOn: IsoDate | null;
  parts: { sent: number; total: number };
  status: OverviewStatus;
  statusLabel: string;
  nextAction: string;
  owner: string | null;
  nextFollowUpOn: IsoDate | null;
  alerts: string[];
  summary: 'pending' | 'ready' | 'failed' | null;
}

export interface Overview {
  today: IsoDate;
  counts: { open: number; attention: number; expectedToday: number };
  rows: OverviewRow[];
}

const methodOf = (route: string | null): OverviewRow['method'] =>
  route === 'B' ? 'FX' : route === 'C' ? 'SWIFT' : 'SEPA';

const berlin = (d: Date | null | undefined) => (d ? todayBerlin(d) : null);

export function nextActionFor(
  r: Pick<OverviewRow, 'status' | 'method' | 'summary' | 'nextFollowUpOn'>,
  today: IsoDate
): string {
  switch (r.status) {
    case 'on_hold':
      return 'Payout on hold: clear the hold before the transfer';
    case 'preparing':
      return r.method === 'FX'
        ? 'Waiting for the law firm to fund SummitFX'
        : 'Waiting for the law firm to send the transfer';
    case 'part_sent':
      return 'Waiting for the remaining transfer';
    case 'funding':
      return 'Waiting for SummitFX to confirm dispatch';
    case 'in_transit':
      return r.summary === 'ready'
        ? 'Waiting for the client to confirm receipt'
        : 'Create the payment summary';
    case 'not_received':
      return r.nextFollowUpOn && r.nextFollowUpOn <= today
        ? 'Follow-up due: check the trace and update the client'
        : 'Investigation open';
    case 'received':
      return 'Done';
  }
}

/**
 * SummitFX has the euros but has not confirmed the dispatch for the set
 * number of working days (Johannes, 23 Dec 2026). Shown under Needs
 * attention only: a payout task would also send a staff e-mail.
 */
export function stallAlert(
  r: Pick<OverviewRow, 'status' | 'fundedOn'>,
  today: IsoDate,
  workingDays: number,
  closures: Closures
): string | null {
  if (r.status !== 'funding' || !r.fundedOn) return null;
  const waited = businessDaysElapsed(r.fundedOn, today, closures);
  return waited >= workingDays
    ? `SummitFX: no dispatch for ${waited} working ${waited === 1 ? 'day' : 'days'}`
    : null;
}

export class PayoutOverviewService {
  static async list(today: IsoDate = todayBerlin()): Promise<Overview> {
    const pairs = await db
      .select({ r: payoutReleases, c: claimsTable })
      .from(payoutReleases)
      .innerJoin(claimsTable, eq(claimsTable.id, payoutReleases.claimId))
      .where(
        and(
          eq(payoutReleases.status, 'signed'),
          ne(claimsTable.status, 'deleted')
        )
      );
    const gated = pairs.filter((p) => readinessGated(p.c));
    const ids = gated.map((p) => p.r.id);
    const claimIds = [...new Set(gated.map((p) => p.c.id))];
    if (!ids.length)
      return {
        today,
        counts: { open: 0, attention: 0, expectedToday: 0 },
        rows: [],
      };

    const [lines, tasks, owners, summaries] = await Promise.all([
      db
        .select()
        .from(payoutLines)
        .where(inArray(payoutLines.payoutReleaseId, ids)),
      db
        .select()
        .from(payoutTasks)
        .where(
          and(
            inArray(payoutTasks.claimId, claimIds),
            eq(payoutTasks.status, 'open')
          )
        ),
      db
        .select({ id: claimCase.id, owner: claimCase.communicationOwner })
        .from(claimCase)
        .where(inArray(claimCase.id, claimIds)),
      PayoutSummaryService.live(ids),
    ]);
    const [{ workingDays: stallDays }, closures] = await Promise.all([
      OpsSettingsService.summitFxStall(),
      OpsSettingsService.closures(),
    ]);
    const investigations = new Map<string, Investigation>();
    for (const claimId of claimIds) {
      const mine = gated.filter((p) => p.c.id === claimId).map((p) => p.r.id);
      for (const [k, v] of await PayoutMissingService.forReleases(
        claimId,
        mine
      ))
        investigations.set(k, v);
    }

    const rows: OverviewRow[] = gated.map(({ r, c }) => {
      const t = clientTransfer(lines.filter((l) => l.payoutReleaseId === r.id));
      const method = methodOf(r.route);
      const account = (r.account as PayoutAccount | null) ?? null;
      const { label, ending } = maskedAccount(account);
      const fundedOn = method === 'FX' ? (t?.completedOn ?? null) : null;
      const sentOn =
        method === 'FX'
          ? (r.onwardTransferDate ?? null)
          : (t?.completedOn ?? null);
      const partsSent = t?.parts.filter((p) => p.paidOn).length ?? 0;
      const inv = investigations.get(r.id) ?? null;
      const summaryRow = summaries.find((s) => s.releaseId === r.id);
      const summary =
        (summaryRow?.status as OverviewRow['summary'] | undefined) ?? null;
      const status: OverviewStatus =
        r.receiptStatus === 'confirmed'
          ? 'received'
          : r.receiptStatus === 'not_received'
            ? 'not_received'
            : sentOn
              ? 'in_transit'
              : c.payoutHoldAt
                ? 'on_hold'
                : method === 'FX' && fundedOn
                  ? 'funding'
                  : partsSent > 0
                    ? 'part_sent'
                    : 'preparing';
      const mineTasks = tasks.filter(
        (k) => k.releaseId === r.id || (!k.releaseId && k.claimId === c.id)
      );
      const stalled = stallAlert(
        { status, fundedOn },
        today,
        stallDays,
        closures
      );
      const alerts = [
        ...new Set([
          ...mineTasks
            .filter((k) => k.urgent)
            .map((k) => PAYOUT_TASK_LABELS[k.kind as PayoutTaskKind] ?? k.kind),
          ...(c.payoutHoldAt ? ['Payout hold'] : []),
          ...(stalled ? [stalled] : []),
          ...(summary === 'failed' ? ['Payment summary failed'] : []),
          ...(status === 'not_received' &&
          inv?.nextFollowUpOn &&
          inv.nextFollowUpOn <= today
            ? ['Follow-up due']
            : []),
        ]),
      ];
      const row: OverviewRow = {
        claimId: c.id,
        releaseId: r.id,
        payoutId: r.id.slice(0, 8),
        clientName: [c.firstName, c.lastName].filter(Boolean).join(' ') || '—',
        netEur: Number(r.clientAmountEur),
        signedAt: r.signedAt ? r.signedAt.toISOString() : null,
        method,
        currency:
          method === 'FX'
            ? (r.onwardCurrency ?? account?.currency ?? null)
            : 'EUR',
        destination: account
          ? `${countryName(account.country)} · ${label} ${ending}`
          : '—',
        sentOn,
        fundedOn,
        expectedArrival: r.expectedArrivalDate ?? null,
        receivedOn:
          r.receiptStatus === 'confirmed' ? berlin(r.receiptStatusAt) : null,
        parts: { sent: partsSent, total: t?.parts.length ?? 1 },
        status,
        statusLabel: OVERVIEW_STATUS_LABELS[status],
        nextAction: '',
        owner: inv?.owner ?? owners.find((o) => o.id === c.id)?.owner ?? null,
        nextFollowUpOn:
          status === 'not_received' ? (inv?.nextFollowUpOn ?? null) : null,
        alerts,
        summary,
      };
      row.nextAction = nextActionFor(row, today);
      return row;
    });

    // Oldest signature first inside Open; History newest first is the UI's.
    rows.sort((a, b) => (a.signedAt ?? '').localeCompare(b.signedAt ?? ''));
    return { today, counts: countsOf(rows, today), rows };
  }
}

/** The three counters, always from the rows themselves. */
export function countsOf(rows: OverviewRow[], today: IsoDate) {
  const open = rows.filter((r) => r.status !== 'received');
  return {
    open: open.length,
    attention: open.filter(
      (r) => r.alerts.length > 0 || r.status === 'not_received'
    ).length,
    expectedToday: open.filter(
      (r) =>
        r.expectedArrival === today &&
        (r.status === 'in_transit' || r.status === 'part_sent')
    ).length,
  };
}

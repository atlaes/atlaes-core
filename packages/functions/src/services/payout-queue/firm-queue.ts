/**
 * What the law firm gets of the queue (launch handover ch. 11,
 * "Überweisungen"). Pure. Only open transfers, one block per release and
 * day group; nothing that is done, no totals of other areas, no internal
 * notes. The full view (index.ts, listQueue) stays inside the backend.
 */

import type { IsoDate } from '../client-updates/schedule';
import { round2 } from '../drv-pack/fee';
import type { QueueCase, QueueDebit, QueueLine, QueueView } from '.';
import type { ProposedPart } from './forecast';

/** Why there is no "Als überwiesen markieren" on a transfer. */
export type FirmLineState =
  | 'open'
  /** Over the limit: two transfers have to be confirmed first. */
  | 'split'
  /** Over two days' limit: ATLAES sets the plan. */
  | 'plan'
  /** An earlier part has not been recorded yet. */
  | 'earlier_part'
  /** No account on record yet. */
  | 'no_account';

export interface FirmLine {
  id: string;
  kind: 'atlaes' | 'client';
  route: string | null;
  currency: string | null;
  part: number;
  parts: number;
  recipient: string;
  account: string;
  bic: string | null;
  bank: string | null;
  /** Changed in Settings since it was queued: has to be confirmed. */
  accountChanged: boolean;
  bankAddress: string | null;
  routing: { label: string; value: string } | null;
  transferMethod: string;
  amount: number;
  reference: string;
  /** Day it fits the limit, and what that day has left after it. */
  plannedOn: IsoDate | null;
  leftAfter: number | null;
  state: FirmLineState;
  /** The two transfers to confirm, or to change while none was sent. */
  split: ProposedPart[] | null;
}

export interface FirmRelease {
  claimId: string;
  releaseId: string;
  instructionVersion: number;
  clientName: string;
  aktenzeichen: string | null;
  signedAt: string | null;
  priority: boolean;
  instructionChanged: boolean;
  onHold: boolean;
  holdReason: string | null;
  hasInstruction: boolean;
  hasDecision: boolean;
  receivedOn: string;
  received: number;
  /** 0 = nothing retained. */
  lawFirmFee: number;
  /** 0 = nothing due. */
  atlaesShare: number;
  lines: FirmLine[];
}

export interface FirmGroup {
  mandates: number;
  transfers: number;
  totalEur: number;
  releases: FirmRelease[];
}

export interface FirmQueue {
  today: IsoDate;
  dailyLimitEur: number;
  recordedTodayEur: number;
  remainingTodayEur: number;
  /** What today has left once every transfer planned for it is out. */
  afterTodayEur: number;
  /** Planned for today. */
  due: FirmGroup;
  /** Stopped by ATLAES: not in any total. */
  onHold: FirmRelease[];
  /** The next banking days, and what cannot be planned yet. */
  later: FirmGroup;
  /** Other debits, today and later. */
  debits: QueueDebit[];
  /** Recent days with more recorded than the limit allows. */
  overruns: { date: IsoDate; totalEur: number }[];
}

function lineState(c: QueueCase, l: QueueLine): FirmLineState {
  if (l.noAccount) return 'no_account';
  if (l.needsPlan) return 'plan';
  if (l.proposal) return 'split';
  const earlier = c.lines.some(
    (x) => x.kind === l.kind && x.part < l.part && x.status === 'open'
  );
  return earlier ? 'earlier_part' : 'open';
}

/** An unsent pair can still be changed; a proposal starts one. */
function splitOf(
  c: QueueCase,
  l: QueueLine,
  today: IsoDate
): ProposedPart[] | null {
  if (l.proposal) return l.proposal.length === 2 ? l.proposal : null;
  if (l.kind !== 'client' || l.parts !== 2 || l.part !== 1) return null;
  const parts = c.lines.filter((x) => x.kind === 'client');
  if (parts.length !== 2 || parts.some((x) => x.status !== 'open')) return null;
  return parts.map((x) => ({
    amount: x.amount,
    date: x.forecast?.date ?? x.plannedOn ?? today,
  }));
}

function release(c: QueueCase, lines: QueueLine[], today: IsoDate) {
  const out: FirmRelease = {
    claimId: c.claimId,
    releaseId: c.releaseId,
    instructionVersion: c.instructionVersion,
    clientName: c.clientName,
    aktenzeichen: c.aktenzeichen,
    signedAt: c.zeSignedAt,
    priority: c.priority,
    instructionChanged: c.instructionChanged,
    onHold: c.onHold,
    holdReason: c.holdReason,
    hasInstruction: c.hasZe,
    hasDecision: c.hasBescheid,
    receivedOn: c.valueDate,
    received: c.totalReceived,
    lawFirmFee: c.lawFirmFee,
    atlaesShare: c.atlaesShare,
    lines: lines.map((l) => ({
      id: l.id,
      kind: l.kind,
      route: l.route,
      currency: l.currency,
      part: l.part,
      parts: l.parts,
      recipient: l.recipient,
      account: l.account,
      bic: l.bic,
      bank: l.bank,
      accountChanged: l.accountChanged,
      bankAddress: l.bankAddress,
      routing: l.routing,
      transferMethod: l.transferMethod,
      amount: l.amount,
      reference: l.reference,
      plannedOn: c.onHold ? null : (l.forecast?.date ?? null),
      leftAfter: c.onHold ? null : (l.forecast?.leftAfter ?? null),
      state: lineState(c, l),
      split: c.onHold ? null : splitOf(c, l, today),
    })),
  };
  return out;
}

/** Of a transfer still to be split, today only sees its first part. */
const amountOn = (l: QueueLine, day: IsoDate): number =>
  l.proposal ? (l.proposal.find((p) => p.date === day)?.amount ?? 0) : l.amount;

export function firmQueue(view: QueueView): FirmQueue {
  const { today } = view;
  const isToday = (l: QueueLine) => l.forecast?.date === today;
  const free = view.cases.filter((c) => !c.onHold);

  const group = (
    pick: (l: QueueLine) => boolean,
    amount: (l: QueueLine) => number
  ): FirmGroup => {
    const picked = free
      .map((c) => ({
        c,
        lines: c.lines.filter((l) => l.status === 'open' && pick(l)),
      }))
      .filter((x) => x.lines.length);
    const all = picked.flatMap((x) => x.lines);
    return {
      mandates: new Set(picked.map((x) => x.c.claimId)).size,
      transfers: all.length,
      totalEur: round2(all.reduce((sum, l) => sum + amount(l), 0)),
      releases: picked.map((x) => release(x.c, x.lines, today)),
    };
  };

  const due = group(isToday, (l) => amountOn(l, today));
  return {
    today,
    dailyLimitEur: view.dailyLimitEur,
    recordedTodayEur: view.paidTodayEur,
    remainingTodayEur: view.remainingTodayEur,
    afterTodayEur: round2(Math.max(0, view.remainingTodayEur - due.totalEur)),
    due,
    onHold: view.cases
      .filter((c) => c.onHold)
      .map((c) =>
        release(
          c,
          c.lines.filter((l) => l.status === 'open'),
          today
        )
      ),
    later: group(
      (l) => !isToday(l),
      (l) => l.amount
    ),
    debits: view.debits,
    overruns: view.overruns,
  };
}

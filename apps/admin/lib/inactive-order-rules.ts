/**
 * Orders without an answer: what the admin screens say and send. Tested in
 * packages/functions/src/utils/inactive-orders-admin-rules.test.ts.
 */

export type InactiveDecision = 'continue' | 'end';

export interface InactiveOrder {
  claimId: string;
  name: string | null;
  /** YYYY-MM-DD, as every day here. */
  orderedOn: string | null;
  state: 'open' | 'decided' | 'due' | 'no_reminder' | 'stopped';
  owedSince: string;
  countedFrom: string;
  owed: string[];
  reminders: string[];
  stoppedDays: number;
  standsStill: string | null;
  /** With 'due', 'no_reminder' and 'stopped': the review before, if any. */
  review: {
    version: number;
    openedOn: string;
    openedNote: string | null;
    decision: InactiveDecision | null;
    reason: string | null;
    termsBasis: string | null;
    effectiveOn: string | null;
    decidedAt: string | null;
    decidedBy: string | null;
    /** Why "to be ended" cannot be recorded today. */
    blocksEnding: string | null;
    answeredSince: boolean;
    ended: boolean;
  } | null;
}

export interface DecisionBody {
  decision: InactiveDecision;
  reason: string;
  effectiveOn: string | null;
  termsBasis: string | null;
  version: number;
}

export const DECISION_LABELS: Record<InactiveDecision, string> = {
  continue: 'The order goes on',
  end: 'The order is to be ended',
};

type Tone = 'neutral' | 'wait' | 'good' | 'bad';

/** One line per order; `date` formats a day. */
export function orderStatus(
  o: InactiveOrder,
  startsOn: string | null,
  today: string,
  date: (day: string) => string
): { tone: Tone; text: string } {
  const r = o.review;
  if (o.state === 'open') return { tone: 'bad', text: 'Waits for a decision' };
  if (o.state === 'decided' && r?.decision) {
    const on = r.effectiveOn ? ` from ${date(r.effectiveOn)}` : '';
    const text = `${DECISION_LABELS[r.decision]}${on}`;
    if (r.ended)
      return { tone: 'neutral', text: `${text}; the claim has ended` };
    if (r.answeredSince)
      return {
        tone: 'wait',
        text: `${text}, but the client has done something since`,
      };
    return { tone: r.decision === 'continue' ? 'good' : 'neutral', text };
  }
  if (o.state === 'stopped')
    return {
      tone: 'neutral',
      text: `No review now: ${o.standsStill ?? 'it stands still'}`,
    };
  if (o.state === 'no_reminder')
    return {
      tone: 'wait',
      text: 'No reminder on record: no review opens by itself',
    };
  if (!startsOn)
    return { tone: 'neutral', text: 'No review opens: no start date is set' };
  return {
    tone: 'neutral',
    text:
      startsOn > today
        ? `The review opens from ${date(startsOn)}`
        : 'The review opens with the next daily run',
  };
}

/** Opening by hand: also what the daily job would open later. */
export const mayOpen = (o: Pick<InactiveOrder, 'state'>): boolean =>
  o.state === 'no_reminder' || o.state === 'due';

/** Once per review: a decision is not changed afterwards. */
export const mayDecide = (o: InactiveOrder): boolean =>
  o.state === 'open' && !!o.review && !o.review.ended;

/** The box with the decision: of this review or of one before. */
export const decisionTitle = (o: Pick<InactiveOrder, 'state'>): string =>
  o.state === 'decided' ? 'Decision' : 'Decision of the review before';

export interface DecisionForm {
  decision: InactiveDecision | '';
  reason: string;
  effectiveOn: string;
  termsBasis: string;
}

/** Null while something is missing. */
export function decisionBody(
  f: DecisionForm,
  version: number,
  today: string
): DecisionBody | null {
  if (!f.decision || f.reason.trim().length < 3) return null;
  if (f.effectiveOn && f.effectiveOn < today) return null;
  const end = f.decision === 'end';
  if (end && (!f.effectiveOn || f.termsBasis.trim().length < 3)) return null;
  return {
    decision: f.decision,
    reason: f.reason.trim(),
    effectiveOn: f.effectiveOn || null,
    termsBasis: end ? f.termsBasis.trim() : null,
    version,
  };
}

/** Null while the input cannot be saved. */
export function settingBody(
  months: string,
  startsOn: string
): { months: number; startsOn: string | null } | null {
  const n = Number(months);
  if (!months.trim() || !Number.isInteger(n) || n < 6 || n > 120) return null;
  return { months: n, startsOn: startsOn || null };
}

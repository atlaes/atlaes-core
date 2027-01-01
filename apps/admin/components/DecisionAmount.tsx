'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  saveDecisionAmount,
  type AwardBasis,
  type EscrowDecision,
  type EscrowRelease,
} from '@/lib/escrow-payout-api';
import { useCan } from '@/contexts/AuthContext';
import { ENDED_CLIENT_TEXT } from '@/lib/release-status';
import {
  Button,
  ErrorText,
  Field,
  StatusDot,
  inputClass,
} from '@/components/ui';

const euro = new Intl.NumberFormat('en-GB', {
  style: 'currency',
  currency: 'EUR',
});
const text = (n: number | null) => (n === null ? '' : n.toFixed(2));
const amount = (v: string): number | null =>
  v.trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v);

/** What opens the payout, by the funds that wait for this decision. */
function opensBy(waiting: EscrowRelease['readiness'] | null): string {
  if (waiting?.heldReason)
    return 'The funds that wait are held for a manager, who has to match them with a reason. This amount alone does not open the payout.';
  if (waiting?.gap === 'award_unclear')
    return 'Funds are waiting already. The payout opens only if a manager saves this and the credit is exactly this amount; otherwise a manager has to match them, with a reason.';
  if (waiting)
    return 'Funds are waiting already. If they are exactly this amount, the payout opens as soon as you save this; otherwise a manager has to match them, with a reason.';
  return 'The payout opens by itself if the credit is exactly this amount.';
}

/**
 * Refund amount of the published decision. After an earlier payout of the
 * case it also needs to be clear whether the decision states the additional
 * amount or the revised total: only the difference is paid out, and the
 * client is not invited before this is recorded.
 */
export function DecisionAmount({
  claimId,
  decision,
  waiting,
  onDone,
}: {
  claimId: string;
  decision: Pick<EscrowDecision, 'decisionId' | 'refundAmountEur' | 'award'> &
    Partial<Pick<EscrowDecision, 'openToClient' | 'endedUndecided'>>;
  /** The open release that is not matched yet, if there is one. */
  waiting: EscrowRelease['readiness'] | null;
  onDone: () => void;
}) {
  const a = decision.award;
  const further = !!a && a.state !== 'paid';
  const unclear = a?.state === 'unclear' && decision.refundAmountEur !== 0;
  const [editing, setEditing] = useState(false);
  const open = editing || unclear;
  const [stated, setStated] = useState(text(decision.refundAmountEur));
  const [basis, setBasis] = useState<AwardBasis | ''>(a?.basis ?? '');
  const [prior, setPrior] = useState(
    text(a?.priorAwardEur ?? a?.suggestedPriorEur ?? null)
  );
  // The decision pays nothing itself, e.g. because another one replaced it.
  const nothing = amount(stated) === 0;
  const can = useCan();
  const notAllowed =
    nothing &&
    decision.refundAmountEur !== 0 &&
    !can('money.approve_difference');
  const save = useMutation({
    mutationFn: () =>
      saveDecisionAmount(claimId, decision.decisionId, {
        refundAmountEur: amount(stated),
        ...(further
          ? nothing
            ? { awardBasis: null, priorAwardEur: null }
            : { awardBasis: basis || null, priorAwardEur: amount(prior) }
          : {}),
      }),
    onSuccess: () => {
      setEditing(false);
      onDone();
    },
  });

  const s = amount(stated);
  const p = amount(prior);
  const additional =
    s === null || p === null || !basis
      ? null
      : Math.round((basis === 'cumulative' ? s - p : s) * 100) / 100;
  const incomplete =
    s === null ||
    (further && !nothing && (additional === null || additional <= 0));

  return (
    <div className="space-y-2 rounded-md border border-gray-200 p-3">
      <StatusDot
        tone={
          decision.refundAmountEur === null ? 'bad' : unclear ? 'bad' : 'good'
        }
      >
        {decision.refundAmountEur === null
          ? 'No refund amount on the decision yet'
          : unclear
            ? `Further decision over ${euro.format(decision.refundAmountEur)}: what is it?`
            : a?.figures
              ? `Additional refund ${euro.format(a.figures.additionalEur)}`
              : `Refund amount ${euro.format(decision.refundAmountEur)}`}
      </StatusDot>
      {unclear && (
        <p className="text-xs text-gray-600">
          A refund was already paid out on this case. Check the decision: does
          it state only the additional amount, or the revised total? The client
          is not invited until this is recorded. If it is the same letter
          recorded twice, a manager sets the amount to 0.00.
        </p>
      )}
      {a?.figures && !open && (
        <p className="text-xs text-gray-600">
          Awarded before {euro.format(a.figures.priorEur)} · new total{' '}
          {euro.format(a.figures.totalEur)}.{' '}
          {decision.openToClient
            ? 'The client sees all three amounts.'
            : decision.endedUndecided
              ? ENDED_CLIENT_TEXT
              : 'The client sees nothing yet; once the payout is open, all three amounts.'}
        </p>
      )}
      {open ? (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field
              label="Amount on the decision (€)"
              htmlFor={`award-stated-${decision.decisionId}`}
            >
              <input
                id={`award-stated-${decision.decisionId}`}
                type="number"
                min="0"
                step="0.01"
                value={stated}
                onChange={(e) => setStated(e.target.value)}
                className={inputClass}
              />
            </Field>
            {further && (
              <>
                <Field
                  label="This amount is"
                  htmlFor={`award-basis-${decision.decisionId}`}
                >
                  <select
                    id={`award-basis-${decision.decisionId}`}
                    value={basis}
                    onChange={(e) => setBasis(e.target.value as AwardBasis)}
                    className={inputClass}
                  >
                    <option value="">Choose…</option>
                    <option value="additional">the additional amount</option>
                    <option value="cumulative">the revised total</option>
                  </select>
                </Field>
                <Field
                  label="Awarded before (€)"
                  htmlFor={`award-prior-${decision.decisionId}`}
                >
                  <input
                    id={`award-prior-${decision.decisionId}`}
                    type="number"
                    min="0"
                    step="0.01"
                    value={prior}
                    onChange={(e) => setPrior(e.target.value)}
                    className={inputClass}
                  />
                </Field>
              </>
            )}
          </div>
          {further && !nothing && additional !== null && (
            <p
              className={`text-xs ${additional > 0 ? 'text-gray-600' : 'text-red-700'}`}
            >
              {additional > 0
                ? `Newly payable: ${euro.format(additional)}. ${opensBy(waiting)}`
                : 'The revised total has to be higher than the amount awarded before.'}
            </p>
          )}
          {notAllowed && (
            <p className="text-xs text-gray-600">
              Only a manager can set the amount to 0.00: no money is awaited for
              the decision after that.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={save.isPending || incomplete || notAllowed}
              onClick={() => save.mutate()}
            >
              {save.isPending ? 'Saving...' : 'Save amount'}
            </Button>
            {editing && (
              <Button
                size="sm"
                disabled={save.isPending}
                onClick={() => {
                  setStated(text(decision.refundAmountEur));
                  setEditing(false);
                }}
              >
                Cancel
              </Button>
            )}
          </div>
        </>
      ) : (
        <Button size="sm" onClick={() => setEditing(true)}>
          {decision.refundAmountEur === null
            ? 'Enter the amount'
            : 'Correct the amount'}
        </Button>
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save the amount" />
      )}
    </div>
  );
}

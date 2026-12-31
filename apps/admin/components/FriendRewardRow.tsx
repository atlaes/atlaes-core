'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  FRIENDS_KEY,
  approveReward,
  decideRecovery,
  decideReward,
  getRewardBankDetails,
  recordLatePayment,
  settleReward,
  type Reward,
} from '@/lib/friend-referrals-api';
import {
  BANK_TEXT,
  HOLD_TEXT,
  RECOVERY_TEXT,
  eur,
  actionLabel,
  missingFor,
  needsConfirmation,
  rewardActions,
  rewardState,
  type RewardAction,
} from '@/lib/friend-referral-rules';
import {
  IntroductionLine,
  partnerText,
  personText,
} from '@/components/FriendReferralCard';
import {
  Button,
  ErrorText,
  Fact,
  Field,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

const EMPTY = { note: '', partnerNotPaid: false, day: '', madeAnyway: '' };

export function FriendRewardRow({ r }: { r: Reward }) {
  const queryClient = useQueryClient();
  const [action, setAction] = useState<RewardAction | null>(null);
  const [form, setForm] = useState(EMPTY);
  // Full numbers stay in this component only, and go when it closes.
  const [rows, setRows] = useState<{ label: string; value: string }[] | null>(
    null
  );
  const run = useMutation({
    mutationFn: async (what: RewardAction) => {
      const note = form.note.trim();
      if (what === 'approve')
        return approveReward(r.id, {
          note: note || null,
          seenReasons: r.holdReasons,
          partnerNotPaid: form.partnerNotPaid,
        });
      if (what === 'settle') return settleReward(r.id, form.day, note || null);
      if (what === 'late')
        return recordLatePayment(r.id, {
          settledOn: form.day,
          reason: note,
          madeAnyway: form.madeAnyway.trim() || null,
        });
      if (what === 'get_back' || what === 'keep')
        return decideRecovery(r.id, what, note);
      return decideReward(r.id, what, note);
    },
    onSuccess: () => {
      setAction(null);
      setForm(EMPTY);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: FRIENDS_KEY }),
  });
  const reveal = useMutation({
    mutationFn: () => getRewardBankDetails(r.id),
    gcTime: 0,
    onSuccess: (d) => setRows(d.rows),
  });
  const state = rewardState(r);
  const missing = action ? missingFor(action, r, form) : null;
  const a = r.bank.account;
  return (
    <section className="space-y-3 border-t border-gray-200 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-gray-900">
          {eur(r.amountCents)} for {personText(r.referrer)}
        </h2>
        <StatusDot tone={state.tone}>{state.text}</StatusDot>
      </div>
      {r.holdReasons.length > 0 && r.status === 'held' && (
        <ul className="list-disc pl-5 text-sm text-red-700">
          {r.holdReasons.map((h) => (
            <li key={h}>{HOLD_TEXT[h]}</li>
          ))}
        </ul>
      )}
      {r.remarks.map((text) => (
        <p key={text} className="text-sm text-amber-800">
          {text}
        </p>
      ))}
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
        <Fact
          label="Referred client"
          value={
            r.claimId ? (
              <Link
                href={`/claims/${r.claimId}`}
                className="text-brand-dark hover:underline"
              >
                {personText(r.friend)}
              </Link>
            ) : (
              personText(r.friend)
            )
          }
        />
        <Fact
          label="Their refund"
          value={`${eur(r.refundCents)} (minimum ${eur(r.minRefundCents)}), seen complete on ${formatDate(r.earnedAt)}`}
        />
        <Fact
          wide
          label="Introductions"
          value={r.introductions.map((i) => (
            <IntroductionLine key={i.id} i={i} />
          ))}
        />
        <Fact
          wide
          label="Partners in the records"
          value={r.partners.map(partnerText).join('; ')}
        />
        <Fact
          wide
          label="Bank details of the referrer"
          value={
            <>
              {BANK_TEXT[r.bank.state]}
              {a &&
                `: ${[a.holder, a.bank, `${a.accountLabel} ending in ${a.accountEnding}`].filter(Boolean).join(', ')}`}
            </>
          }
        />
        {r.decision && (
          <Fact
            wide
            label="Decision"
            value={[
              formatDate(r.decision.at, true),
              r.decision.by,
              r.decision.note,
            ]
              .filter(Boolean)
              .join(', ')}
          />
        )}
        {r.settled && (
          <Fact
            wide
            label="Paid outside the platform"
            value={[formatDate(r.settled.on), r.settled.by, r.settled.note]
              .filter(Boolean)
              .join(', ')}
          />
        )}
        {r.recovery && (
          <Fact
            wide
            label="Getting it back"
            value={[
              RECOVERY_TEXT[r.recovery.state],
              r.recovery.at && formatDate(r.recovery.at, true),
              r.recovery.by,
              r.recovery.note,
            ]
              .filter(Boolean)
              .join(', ')}
          />
        )}
      </dl>
      {rows ? (
        <div className="space-y-2">
          <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
            {rows.map((x) => (
              <Fact key={x.label} label={x.label} value={x.value} />
            ))}
          </dl>
          <Button size="sm" onClick={() => setRows(null)}>
            Hide bank details
          </Button>
        </div>
      ) : (
        r.status === 'approved' &&
        a && (
          <div>
            <Button
              size="sm"
              disabled={reveal.isPending}
              onClick={() => reveal.mutate()}
            >
              Show bank details
            </Button>
            <p className="mt-1 text-xs text-gray-500">
              Every look is recorded.
            </p>
          </div>
        )
      )}
      {reveal.isError && (
        <ErrorText error={reveal.error} fallback="Could not load them" />
      )}
      {action ? (
        <div className="max-w-md space-y-3">
          {(action === 'settle' || action === 'late') && (
            <Field
              label="Day of the transfer"
              hint={
                action === 'late' && r.late
                  ? `Only for a transfer that was really made. The cancellation of the refund was recorded on ${formatDate(r.late.goneOn)}.`
                  : 'Credit note and transfer are made outside the platform. This only records it.'
              }
            >
              <input
                type="date"
                className={inputClass}
                value={form.day}
                onChange={(e) => setForm({ ...form, day: e.target.value })}
              />
            </Field>
          )}
          <Field
            label={
              action === 'settle' ||
              (action === 'approve' && !r.holdReasons.length)
                ? 'Note (optional)'
                : 'Reason'
            }
          >
            <textarea
              rows={3}
              className={inputClass}
              value={form.note}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
            />
          </Field>
          {action === 'late' && needsConfirmation(r.late, form.day) && (
            <Field label="This day is not before the cancellation. Confirm in words that the transfer was made anyway">
              <textarea
                rows={2}
                className={inputClass}
                value={form.madeAnyway}
                onChange={(e) =>
                  setForm({ ...form, madeAnyway: e.target.value })
                }
              />
            </Field>
          )}
          {action === 'approve' && r.holdReasons.includes('partner') && (
            <label className="flex items-start gap-2 text-sm text-gray-900">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={form.partnerNotPaid}
                onChange={(e) =>
                  setForm({ ...form, partnerNotPaid: e.target.checked })
                }
              />
              No partner was or will be paid for this person
            </label>
          )}
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={!!missing || run.isPending}
              onClick={() => run.mutate(action)}
            >
              {actionLabel(action, r.status)}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setAction(null)}>
              Cancel
            </Button>
            {missing && (
              <span className="text-xs text-gray-500">{missing}</span>
            )}
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          {rewardActions(r).map((x) => (
            <Button
              key={x}
              size="sm"
              variant={x === 'approve' ? 'primary' : 'secondary'}
              onClick={() => {
                run.reset();
                setForm(EMPTY);
                setAction(x);
              }}
            >
              {actionLabel(x, r.status)}
            </Button>
          ))}
        </div>
      )}
      {run.isError && <ErrorText error={run.error} fallback="Could not save" />}
    </section>
  );
}

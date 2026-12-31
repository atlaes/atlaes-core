'use client';

import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  FRIENDS_KEY,
  getClaimReferral,
  reportReferralConflict,
  type Introduction,
  type PartnerInRecords,
  type Person,
} from '@/lib/friend-referrals-api';
import {
  ENTRY_TEXT,
  HOLD_TEXT,
  ORDER_TEXT,
  rewardState,
} from '@/lib/friend-referral-rules';
import {
  Button,
  ErrorText,
  Field,
  formatDate,
  inputClass,
} from '@/components/ui';

export const personText = (p: Person | null) =>
  p ? [p.name, p.email].filter(Boolean).join(', ') : 'Deleted account';

export function IntroductionLine({ i }: { i: Introduction }) {
  return (
    <div className="text-sm text-gray-900">
      <p className={i.voided ? 'text-gray-500 line-through' : ''}>
        {personText(i.referrer)}, {formatDate(i.introducedAt, !i.dayOnly)}{' '}
        {ENTRY_TEXT[i.entry] ?? i.entry}
      </p>
      {!i.confirmed && !i.voided && (
        <p className="text-xs text-amber-800">
          Not confirmed by the person, so it does not count
        </p>
      )}
      {i.note && <p className="text-xs text-gray-500">{i.note}</p>}
      {i.voided && (
        <p className="text-xs text-gray-500">Withdrawn: {i.voided.reason}</p>
      )}
      {i.conflict && (
        <p className="text-xs text-red-700">
          Conflict reported on {formatDate(i.conflict.at)}
          {i.conflict.by ? ` by ${i.conflict.by}` : ''}: {i.conflict.note}
        </p>
      )}
    </div>
  );
}

export const partnerText = (p: PartnerInRecords) =>
  `${p.partner}, ${p.at ? formatDate(p.at, !p.dayOnly) : 'no date'} (${ORDER_TEXT[p.order]})`;

/**
 * Claim page: which client introduced this person. Shown to everybody who
 * works on the case, without amounts. Nothing is shown when nobody did.
 */
export function FriendReferralCard({
  claimId,
  wrap,
}: {
  claimId: string;
  wrap: (body: ReactNode) => ReactNode;
}) {
  const queryClient = useQueryClient();
  const key = [...FRIENDS_KEY, 'claim', claimId];
  const view = useQuery({
    queryKey: key,
    queryFn: () => getClaimReferral(claimId),
  });
  const [note, setNote] = useState<string | null>(null);
  const report = useMutation({
    mutationFn: (text: string) => reportReferralConflict(claimId, text),
    onSuccess: (next) => {
      queryClient.setQueryData(key, next);
      setNote(null);
    },
  });
  if (view.isLoading) return null;
  if (!view.data)
    return wrap(
      <ErrorText error={view.error} fallback="Could not load the referral" />
    );
  const { introductions, partners, reward } = view.data;
  if (!introductions.length) return null;
  const open =
    !reward || reward.status === 'review' || reward.status === 'held';
  return wrap(
    <div className="space-y-2">
      {introductions.map((i) => (
        <IntroductionLine key={i.id} i={i} />
      ))}
      {partners.length > 0 && (
        <p className="text-sm text-gray-900">
          Partner in the records: {partners.map(partnerText).join('; ')}
        </p>
      )}
      {reward && (
        <p className="text-sm text-gray-700">
          Reward:{' '}
          {reward.status === 'review'
            ? 'a manager decides'
            : rewardState({ status: reward.status, settled: null }).text}
          {reward.status === 'held' &&
            ` (${reward.holdReasons.map((r) => HOLD_TEXT[r]).join('; ')})`}
        </p>
      )}
      {open &&
        introductions.some((i) => !i.voided) &&
        (note === null ? (
          <Button size="sm" onClick={() => setNote('')}>
            Report a conflict
          </Button>
        ) : (
          <div className="max-w-md space-y-2">
            <Field
              label="What is the conflict"
              htmlFor="friend-conflict"
              hint="It holds the reward until a manager decides. The claim goes on as usual."
            >
              <textarea
                id="friend-conflict"
                rows={3}
                className={inputClass}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </Field>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="primary"
                disabled={note.trim().length < 3 || report.isPending}
                onClick={() => report.mutate(note.trim())}
              >
                Report
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setNote(null)}>
                Cancel
              </Button>
            </div>
            {report.isError && (
              <ErrorText error={report.error} fallback="Could not save" />
            )}
          </div>
        ))}
    </div>
  );
}

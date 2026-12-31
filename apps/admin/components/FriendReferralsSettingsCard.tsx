'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type FriendReferralsSetting,
} from '@/lib/ops-settings-api';
import { ErrorText, Spinner } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → the referral card and the field for a friend's code. */
export function FriendReferralsSettingsCard() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'friend_referrals');
  const save = useMutation({
    mutationFn: (on: boolean) =>
      saveOpsSetting('friend_referrals', { enabled: on }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
  const value = setting?.value as unknown as FriendReferralsSetting | undefined;
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">Refer a friend</h2>
      {settings.isLoading ? (
        <Spinner />
      ) : !value ? (
        <div className="mt-3">
          <ErrorText
            error={settings.error}
            fallback="Could not load the settings"
          />
        </div>
      ) : (
        <label className="mt-3 flex max-w-md items-start gap-2 text-sm text-gray-900">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={value.enabled}
            disabled={save.isPending}
            onChange={(e) => save.mutate(e.target.checked)}
          />
          <span>
            Show the referral card to clients whose refund is complete, and the
            field for a friend’s code on the public forms
            <span className="mt-0.5 block text-xs text-gray-500">
              Turn it on once the terms of the reward are approved. Turned off,
              no code is taken, also not from links sent before. Introductions
              and rewards on record stay.
            </span>
          </span>
        </label>
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </section>
  );
}

'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type PayoutSigningSetting,
} from '@/lib/ops-settings-api';
import {
  Button,
  ErrorText,
  Spinner,
  StatusDot,
  formatDate,
} from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → stop or allow the signing of payment instructions. */
export function PayoutSigningCard() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'payout_signing');
  const paused = (setting?.value as PayoutSigningSetting | undefined)?.paused;
  const save = useMutation({
    mutationFn: (next: boolean) =>
      saveOpsSetting('payout_signing', { paused: next }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">
            Signing of payment instructions
          </h2>
          <p className="mt-0.5 max-w-md text-xs text-gray-500">
            While paused, no client can sign, and no payout invitation or
            signing reminder is sent. Clients can still review their decision.
            Signed instructions are kept and their payouts continue.
          </p>
        </div>
        {paused !== undefined && (
          <StatusDot tone={paused ? 'wait' : 'good'}>
            {paused ? 'Paused' : 'Open'}
          </StatusDot>
        )}
      </div>
      {settings.isLoading ? (
        <Spinner />
      ) : settings.isError || paused === undefined ? (
        <div className="mt-3">
          <ErrorText
            error={settings.error}
            fallback="Could not load the settings"
          />
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <p className="text-sm text-gray-800">
            {setting?.updatedAt
              ? `Changed ${formatDate(setting.updatedAt, true)}${setting.updatedByEmail ? ` by ${setting.updatedByEmail}` : ''}`
              : 'Default for this environment, not changed yet'}
          </p>
          {save.isError && (
            <ErrorText error={save.error} fallback="Could not save" />
          )}
          <Button
            size="sm"
            variant={paused ? undefined : 'danger'}
            disabled={save.isPending}
            onClick={() => {
              if (
                !paused ||
                window.confirm(
                  'Allow signing? Clients can sign binding payment instructions again, and waiting invitations go out with the next daily run.'
                )
              )
                save.mutate(!paused);
            }}
          >
            {save.isPending
              ? 'Saving…'
              : paused
                ? 'Allow signing'
                : 'Pause signing'}
          </Button>
        </div>
      )}
    </section>
  );
}

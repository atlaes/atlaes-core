'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type StatementImportSetting,
} from '@/lib/ops-settings-api';
import { FUNDS_KEY } from '@/lib/funds-received-api';
import { ErrorText, Spinner } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → whether a person confirms every bank statement. */
export function StatementConfirmCard() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'statement_import');
  const save = useMutation({
    mutationFn: (on: boolean) =>
      saveOpsSetting('statement_import', { confirm_every_file: on }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: [FUNDS_KEY] });
    },
  });
  const value = setting?.value as unknown as StatementImportSetting | undefined;
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Booking bank statements
      </h2>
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
            checked={value.confirm_every_file}
            disabled={save.isPending}
            onChange={(e) => save.mutate(e.target.checked)}
          />
          <span>
            A person confirms every file before anything is booked
            <span className="mt-0.5 block text-xs text-gray-500">
              Without this, a file that looks like one confirmed before is
              booked on its own. Leave it on until the real export of the escrow
              account is known.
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

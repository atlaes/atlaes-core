'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type SurvivorPacksSetting,
} from '@/lib/ops-settings-api';
import { ErrorText, Spinner } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → build the DRV pack of a surviving spouse; off by default. */
export function SurvivorPacksSettingsCard() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const setting = settings.data?.find((s) => s.key === 'survivor_packs');
  const save = useMutation({
    mutationFn: (enabled: boolean) =>
      saveOpsSetting('survivor_packs', { enabled }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        DRV packs for surviving spouses (GPR)
      </h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        Off: the pack is prepared by hand and the claim cannot go to the law
        firm. On: the pack is built like any other, with the late spouse as the
        insured person, and the claim can be released after the ATLAES check.
        Switch it on only after the law firm has checked one example. If you
        switch it off again, the firm can no longer download survivor packs it
        has not posted.
      </p>
      {settings.isLoading ? (
        <Spinner />
      ) : !setting ? (
        <div className="mt-3">
          <ErrorText
            error={settings.error}
            fallback="Could not load the settings"
          />
        </div>
      ) : (
        <label className="mt-3 flex items-center gap-2 text-sm text-gray-800">
          <input
            type="checkbox"
            checked={(setting.value as SurvivorPacksSetting).enabled}
            disabled={save.isPending}
            onChange={(e) => save.mutate(e.target.checked)}
          />
          Build the packs for surviving spouses
        </label>
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </section>
  );
}

'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type ManualApplicationSetting,
} from '@/lib/ops-settings-api';
import { ErrorText, Spinner } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → stop the V0901 for Turkish citizens outside Germany. */
export function ManualApplicationSettingsCard() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const value = settings.data?.find((s) => s.key === 'manual_application')
    ?.value as ManualApplicationSetting | undefined;
  const save = useMutation({
    mutationFn: (enabled: boolean) =>
      saveOpsSetting('manual_application', { enabled }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Turkish citizens abroad: application by hand (GPR)
      </h2>
      <p className="mt-0.5 max-w-md text-xs text-gray-500">
        They live outside Germany and apply on another form than the V0901. For
        countries other than Türkiye this counts only for claims submitted since
        the rule was widened; older claims go on with the V0901. While this is
        on, no pack is built and no claim is released with the V0901; a manager
        records the form prepared by hand on the claim. Packs that exist already
        stay as they are. A recorded form stays in its pack when this is
        switched off.
      </p>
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
        <label className="mt-3 flex items-center gap-2 text-sm text-gray-700">
          <input
            type="checkbox"
            checked={value.enabled}
            disabled={save.isPending}
            onChange={(e) => save.mutate(e.target.checked)}
          />
          Hold these claims until the application was prepared by hand
        </label>
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </section>
  );
}

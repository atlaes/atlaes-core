'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type LetterTranslationSetting,
} from '@/lib/ops-settings-api';
import { getStaff } from '@/lib/staff-api';
import { ErrorText, Spinner } from '@/components/ui';

const QUERY_KEY = ['admin-ops-settings'];

/** Settings → translation of DRV letters, and who reads German. */
export function LetterTranslationCard() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: getOpsSettings });
  const staff = useQuery({ queryKey: ['admin-staff'], queryFn: getStaff });
  const save = useMutation({
    mutationFn: (value: LetterTranslationSetting) =>
      saveOpsSetting('letter_translation', value),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: ['admin-letters'] });
    },
  });
  const value = settings.data?.find((s) => s.key === 'letter_translation')
    ?.value as unknown as LetterTranslationSetting | undefined;
  const people = staff.data?.filter((p) => p.role === 'case_manager');
  return (
    <section
      id="letter-translation"
      className="scroll-mt-6 rounded-lg border border-gray-200 bg-white p-4"
    >
      <h2 className="text-sm font-semibold text-gray-900">
        DRV letters: translation and German readers
      </h2>
      {settings.isLoading || staff.isLoading ? (
        <Spinner />
      ) : !value || !people ? (
        <div className="mt-3">
          <ErrorText
            error={settings.error ?? staff.error}
            fallback="Could not load the settings"
          />
        </div>
      ) : (
        <div className="mt-3 max-w-md space-y-4 text-sm text-gray-900">
          {!value.enabled && value.german_readers.length === 0 && (
            <p
              role="status"
              className="rounded-md bg-amber-50 px-3 py-2 text-amber-900"
            >
              The reading check is not active yet: letters are closed without a
              German reader. It starts with the first letter that comes in after
              you turn on the translation or name a German reader.
            </p>
          )}
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={value.enabled}
              disabled={save.isPending}
              onChange={(e) =>
                save.mutate({ ...value, enabled: e.target.checked })
              }
            />
            <span>
              Translate DRV letters into English
              <span className="mt-0.5 block text-xs text-gray-500">
                Sends the full text of each new letter to the translation
                service (Mistral). Turn it on only when data protection has
                agreed. Open letters that came in while it was off are
                translated too.
              </span>
            </span>
          </label>
          <fieldset disabled={save.isPending}>
            <legend className="font-medium">German readers</legend>
            <p className="mb-2 text-xs text-gray-500">
              They may confirm a German original. Managers always may. Once one
              is named, a new letter without a complete translation can only be
              closed after that check. Letters already here are not held up.
            </p>
            {people.length === 0 && (
              <p className="text-gray-500">No case managers yet.</p>
            )}
            {people.map((p) => (
              <label key={p.id} className="flex items-center gap-2 py-0.5">
                <input
                  type="checkbox"
                  checked={value.german_readers.includes(p.id)}
                  onChange={(e) =>
                    save.mutate({
                      ...value,
                      german_readers: e.target.checked
                        ? [...value.german_readers, p.id]
                        : value.german_readers.filter((id) => id !== p.id),
                    })
                  }
                />
                {p.name ?? p.email}
              </label>
            ))}
          </fieldset>
        </div>
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </section>
  );
}

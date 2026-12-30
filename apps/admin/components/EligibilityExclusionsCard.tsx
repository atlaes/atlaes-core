'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOpsSettings,
  saveOpsSetting,
  type EligibilityExclusion,
  type EligibilityExclusionsSetting,
} from '@/lib/ops-settings-api';
import { getExclusionStats } from '@/lib/eligibility-leads-api';
import {
  Button,
  ErrorText,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

/**
 * Settings → Eligibility rules → Countries we don't serve (Johannes, 16 Dec
 * 2026; moved from Eligibility leads for the handover of 29 Dec).
 * Citizenship + residence pairs the GPR check answers with "We're
 * currently unable to offer our service" and no sign-up. Every such check
 * is counted anonymously. Saved as the ops setting
 * "eligibility_exclusions" (audited); the site picks a change up within a
 * minute or two.
 */

const SETTINGS_KEY = ['admin-ops-settings'];
const STATS_KEY = ['admin-eligibility-exclusion-stats'];

const regionNames =
  typeof Intl !== 'undefined' && 'DisplayNames' in Intl
    ? new Intl.DisplayNames(['en'], { type: 'region' })
    : null;

function countryName(code: string): string {
  if (!/^[A-Z]{2}$/.test(code)) return '';
  try {
    const name = regionNames?.of(code);
    return name && name !== code ? name : '';
  } catch {
    return '';
  }
}

const label = (code: string) => {
  const name = countryName(code);
  return name ? `${name} (${code})` : code;
};

const EMPTY: EligibilityExclusion = {
  citizenship: '',
  residence: '',
  note: null,
};

export function EligibilityExclusionsCard() {
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: getOpsSettings,
  });
  const stats = useQuery({ queryKey: STATS_KEY, queryFn: getExclusionStats });
  const setting = settings.data?.find(
    (s) => s.key === 'eligibility_exclusions'
  );
  const value = setting?.value as EligibilityExclusionsSetting | undefined;
  const rules = value?.rules ?? [];

  const [draft, setDraft] = useState<EligibilityExclusion[] | null>(null);
  const save = useMutation({
    mutationFn: (next: EligibilityExclusion[]) =>
      saveOpsSetting('eligibility_exclusions', {
        rules: next.map((r) => ({
          citizenship: r.citizenship.trim().toUpperCase(),
          residence: r.residence.trim().toUpperCase(),
          note: r.note?.trim() || null,
        })),
      }),
    onSuccess: () => {
      setDraft(null);
      queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
    },
  });

  const countOf = (r: EligibilityExclusion) =>
    stats.data?.find(
      (s) => s.citizenship === r.citizenship && s.residence === r.residence
    );
  const patch = (i: number, p: Partial<EligibilityExclusion>) =>
    setDraft((d) => (d ?? []).map((r, j) => (j === i ? { ...r, ...p } : r)));

  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">
            Countries we don’t serve
          </h2>
          <p className="mt-0.5 max-w-xl text-xs text-gray-500">
            A citizen of the first country living in the second gets “We’re
            currently unable to offer our service” and no sign-up button. The
            same citizens living anywhere else go through the normal checks.
            Each such check is counted (no personal data).
          </p>
        </div>
        {!draft && setting && (
          <Button
            size="sm"
            onClick={() => {
              save.reset();
              setDraft(rules.map((r) => ({ ...r })));
            }}
          >
            Edit
          </Button>
        )}
      </div>

      {settings.isLoading ? (
        <Spinner />
      ) : settings.isError ? (
        <div className="mt-3">
          <ErrorText
            error={settings.error}
            fallback="Could not load the list"
          />
        </div>
      ) : draft ? (
        <div className="mt-3 space-y-2">
          {draft.map((r, i) => (
            <div key={i} className="flex flex-wrap items-end gap-2">
              <CodeInput
                id={`excl-cit-${i}`}
                label="Citizenship"
                value={r.citizenship}
                onChange={(v) => patch(i, { citizenship: v })}
              />
              <CodeInput
                id={`excl-res-${i}`}
                label="Living in"
                value={r.residence}
                onChange={(v) => patch(i, { residence: v })}
              />
              <label className="block min-w-[12rem] flex-1 text-sm">
                <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-gray-500">
                  Note (internal)
                </span>
                <input
                  value={r.note ?? ''}
                  maxLength={200}
                  onChange={(e) => patch(i, { note: e.target.value })}
                  className={inputClass}
                />
              </label>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  setDraft((d) => (d ?? []).filter((_, j) => j !== i))
                }
              >
                Remove
              </Button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2 pt-2">
            <Button
              size="sm"
              onClick={() => setDraft((d) => [...(d ?? []), { ...EMPTY }])}
            >
              Add a country pair
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={save.isPending}
              onClick={() => save.mutate(draft)}
            >
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
          {save.isError && (
            <ErrorText error={save.error} fallback="Could not save" />
          )}
        </div>
      ) : rules.length === 0 ? (
        <p className="mt-3 text-sm text-gray-500">
          None: every country pair goes through the normal checks.
        </p>
      ) : (
        <table className="mt-3 w-full text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-gray-500">
              <th className="py-1 pr-3 font-medium">Citizenship</th>
              <th className="py-1 pr-3 font-medium">Living in</th>
              <th className="py-1 pr-3 text-right font-medium">Last 30 days</th>
              <th className="py-1 pr-3 text-right font-medium">Total</th>
              <th className="py-1 font-medium">Last seen</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rules.map((r) => {
              const s = countOf(r);
              return (
                <tr key={`${r.citizenship}/${r.residence}`}>
                  <td className="py-1.5 pr-3 text-gray-900">
                    {label(r.citizenship)}
                    {r.note && (
                      <div className="text-xs text-gray-500">{r.note}</div>
                    )}
                  </td>
                  <td className="py-1.5 pr-3 text-gray-900">
                    {label(r.residence)}
                  </td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">
                    {stats.isLoading ? '…' : (s?.last30Days ?? 0)}
                  </td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">
                    {stats.isLoading ? '…' : (s?.total ?? 0)}
                  </td>
                  <td className="py-1.5 text-gray-600">
                    {s?.lastAt ? formatDate(s.lastAt) : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {setting?.source === 'default' && !draft && (
        <p className="mt-2 text-xs text-gray-400">
          Built-in default list; nothing saved here yet.
        </p>
      )}
    </section>
  );
}

function CodeInput({
  id,
  label: text,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const code = value.trim().toUpperCase();
  const name = countryName(code);
  return (
    <label htmlFor={id} className="block w-40 text-sm">
      <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-gray-500">
        {text}
      </span>
      <input
        id={id}
        value={value}
        maxLength={2}
        placeholder="MA"
        onChange={(e) => onChange(e.target.value.toUpperCase())}
        className={`${inputClass} uppercase`}
      />
      <span className="mt-1 block h-4 truncate text-xs text-gray-500">
        {code.length === 2 ? name || 'Unknown code' : 'Two-letter code'}
      </span>
    </label>
  );
}

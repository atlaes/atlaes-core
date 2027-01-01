'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  SETTINGS_GROUPS,
  sectionsOf,
  settingsGroupOf,
  type SettingsGroup,
} from '@/lib/settings-groups';
import { useScrollToHash } from '@/components/home/useScrollToHash';
import { SettingsSectionView } from '@/components/settings/SettingsSections';

const readHash = () => {
  try {
    return decodeURIComponent(window.location.hash.slice(1));
  } catch {
    return '';
  }
};

/** The eight groups, one open at a time; the address says which. */
export function SettingsGroups() {
  const params = useSearchParams();
  const query = params.toString();
  // Not known while the page is rendered on the server.
  const [hash, setHash] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setHash(readHash());
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, [query]);

  const open =
    hash === null ? null : settingsGroupOf(hash, params.get('group'));
  // A group that was open stays on the page, hidden: what was typed is kept.
  const [visited, setVisited] = useState<SettingsGroup[]>([]);
  if (open && !visited.includes(open)) setVisited([...visited, open]);
  useScrollToHash(!!hash, hash ?? '');

  const select = (group: SettingsGroup) => {
    if (group === open) return;
    const next = new URLSearchParams(query);
    next.set('group', group);
    // No navigation: the other groups keep what was typed.
    window.history.pushState(null, '', `?${next}`);
    setHash('');
    window.scrollTo({ top: 0 });
  };

  return (
    <div className="gap-8 md:grid md:grid-cols-[13rem_minmax(0,1fr)]">
      <nav aria-label="Groups of settings" className="mb-5 md:mb-0">
        <ul className="flex flex-wrap gap-1 md:sticky md:top-6 md:flex-col">
          {SETTINGS_GROUPS.map((g) => (
            <li key={g.key}>
              <button
                type="button"
                aria-current={open === g.key ? 'page' : undefined}
                onClick={() => select(g.key)}
                className={`w-full rounded-md px-3 py-2 text-left text-sm ${
                  open === g.key
                    ? 'bg-gray-100 font-medium text-gray-900'
                    : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                }`}
              >
                {g.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="max-w-2xl">
        {SETTINGS_GROUPS.filter((g) => visited.includes(g.key)).map((g) => (
          <Group
            key={g.key}
            group={g.key}
            label={g.label}
            hidden={open !== g.key}
          />
        ))}
      </div>
    </div>
  );
}

function Group({
  group,
  label,
  hidden,
}: {
  group: SettingsGroup;
  label: string;
  hidden: boolean;
}) {
  const { main, other } = sectionsOf(group);
  return (
    <section aria-label={label} hidden={hidden}>
      <h2 className="mb-4 text-base font-semibold text-gray-900">{label}</h2>
      <div className="space-y-7">
        {main.map((s) => (
          <SettingsSectionView key={s.id} section={s} />
        ))}
      </div>
      {other.length > 0 && (
        <div className="mt-8 border-t border-gray-200 pt-5">
          <h3 className="mb-4 text-sm font-semibold text-gray-900">
            CompanyPension and other services
          </h3>
          <div className="space-y-7">
            {other.map((s) => (
              <SettingsSectionView key={s.id} section={s} />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

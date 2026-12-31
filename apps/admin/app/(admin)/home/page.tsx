'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth, useCan } from '@/contexts/AuthContext';
import { getMyWork, setLandingTab, visitHome } from '@/lib/staff-home-api';
import {
  HOME_TABS,
  contextQuery,
  greeting,
  homeHref,
  parseContext,
  type QueueContext,
} from '@/lib/staff-home-rules';
import { StatementWarning } from '@/components/funds-received/StatementWarning';
import { ManagementPanel } from '@/components/home/Management';
import { MyWorkPanel } from '@/components/home/MyWork';
import { TeamOverviewPanel } from '@/components/home/TeamOverview';
import { useScrollToHash } from '@/components/home/useScrollToHash';
import { UninvitedOrdersNote } from '@/components/UninvitedOrdersNote';
import { Button, ErrorText, PageHeader, Spinner } from '@/components/ui';

const HOME_STATE = ['staff-home-state'];

/**
 * Home: My Work for everyone, Team Overview and Management for managers.
 * The tab, the filter and the selected person are in the address, so the
 * way back from a claim leads to the same list.
 */
export default function HomePage() {
  const { user } = useAuth();
  const can = useCan();
  const manager = can('team.view');
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();

  // Opening Home and coming back to its window count as a look; the
  // refresh of the lists every minute does not.
  const state = useQuery({
    queryKey: HOME_STATE,
    queryFn: visitHome,
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  });
  const mine = useQuery({
    queryKey: ['staff-home', 'my-work', state.data?.newSince ?? null],
    queryFn: () => getMyWork('mine'),
    enabled: !state.isLoading,
    refetchInterval: 60_000,
  });
  const remember = useMutation({
    mutationFn: setLandingTab,
    onSuccess: (next) => queryClient.setQueryData(HOME_STATE, next),
  });
  useScrollToHash(!!mine.data);

  if (state.isLoading) return <Spinner full />;

  const landing = state.data?.landingTab ?? 'my_work';
  const wanted = parseContext(params, landing);
  // Someone else's link to a manager tab opens My Work.
  const ctx: QueueContext =
    manager || wanted.tab === 'my_work' ? wanted : { tab: 'my_work' };
  const setCtx = (next: QueueContext) =>
    router.replace(`/home?${contextQuery(next)}`, { scroll: false });
  const counts = mine.data?.counts;

  return (
    <div>
      <PageHeader
        title={greeting(
          new Date().getHours(),
          user?.profile?.firstName,
          counts?.current ?? null
        )}
        actions={
          ctx.tab !== 'my_work' && !!counts?.urgent ? (
            <Link
              href={homeHref({ tab: 'my_work' })}
              className="rounded-md bg-red-50 px-3 py-1.5 text-sm font-medium text-red-800 hover:underline"
            >
              Your urgent tasks: {counts.urgent}
            </Link>
          ) : null
        }
      />
      <StatementWarning link />
      {can('cases.work') && <UninvitedOrdersNote />}
      {manager && (
        <div className="mb-5 flex flex-wrap items-end justify-between gap-2 border-b border-gray-200">
          <nav className="flex gap-1" aria-label="Home">
            {HOME_TABS.map((t) => (
              <Link
                key={t.key}
                href={homeHref({ tab: t.key })}
                aria-current={ctx.tab === t.key ? 'page' : undefined}
                className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm ${
                  ctx.tab === t.key
                    ? 'border-brand-dark font-medium text-brand-dark'
                    : 'border-transparent text-gray-500 hover:text-gray-800'
                }`}
              >
                {t.label}
                {t.key === 'my_work' && counts ? ` (${counts.current})` : ''}
              </Link>
            ))}
          </nav>
          {state.data &&
            (ctx.tab === landing ? (
              <span className="pb-2 text-xs text-gray-500">
                Home opens on this tab
              </span>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                className="mb-1"
                disabled={remember.isPending}
                onClick={() => remember.mutate(ctx.tab)}
              >
                Always open Home on this tab
              </Button>
            ))}
        </div>
      )}
      {remember.isError && (
        <ErrorText error={remember.error} fallback="Could not save the tab" />
      )}
      {ctx.tab === 'team' ? (
        <TeamOverviewPanel ctx={ctx} setCtx={setCtx} />
      ) : ctx.tab === 'management' ? (
        <ManagementPanel ctx={ctx} />
      ) : (
        <MyWorkPanel mine={mine} ctx={ctx} setCtx={setCtx} />
      )}
    </div>
  );
}

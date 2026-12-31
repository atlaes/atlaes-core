'use client';

import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/contexts/AuthContext';
import { getCustomerViews, startCustomerView } from '@/lib/customer-view-api';
import { customerViewState } from '@/lib/customer-view-rules';
import { Button, ErrorText, Spinner, formatDate } from '@/components/ui';

/**
 * Claim page: opens the client's account in a new tab, read-only and for
 * this claim. Nothing for people who may not (the server decides).
 */
export function ViewAsCustomerButton({ claimId }: { claimId: string }) {
  const allowed = useCan()('customer.view_as');
  const queryClient = useQueryClient();
  const start = useMutation({
    mutationFn: async () => {
      // Opened in the click itself, or the browser blocks it as a pop-up.
      const tab = window.open('', '_blank');
      if (!tab)
        throw new Error('Your browser blocked the new tab. Please allow it.');
      tab.opener = null;
      try {
        const { url } = await startCustomerView(claimId);
        tab.location.replace(url);
      } catch (error) {
        tab.close();
        throw error;
      }
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['customer-views'] }),
  });
  if (!allowed) return null;
  return (
    <>
      <Button
        disabled={start.isPending}
        onClick={() => start.mutate()}
        title="Opens the client's account read-only for 15 minutes. The start is logged; the client is not told."
      >
        {start.isPending ? 'Opening…' : 'View as customer'}
      </Button>
      {start.isError && (
        <ErrorText
          error={start.error}
          fallback="Could not open the client's account"
        />
      )}
    </>
  );
}

/**
 * Who looked at a client's account and when: for one claim, or the latest
 * of all. Shows nothing to anyone but managers.
 */
export function CustomerViewLog({ claimId }: { claimId?: string }) {
  const manager = useCan()('team.view');
  const views = useQuery({
    queryKey: ['customer-views', claimId ?? 'all'],
    queryFn: () => getCustomerViews(claimId),
    enabled: manager,
  });
  if (!manager) return null;
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-gray-900">
        Accounts viewed as customer
      </h2>
      <p className="mt-0.5 text-xs text-gray-500">
        Every start of the read-only staff view
        {claimId ? ' of this claim' : ''}, latest 100. Only managers see this.
      </p>
      {views.isLoading ? (
        <Spinner />
      ) : !views.data ? (
        <ErrorText error={views.error} fallback="Could not load the log" />
      ) : !views.data.length ? (
        <p className="mt-3 text-sm text-gray-500">Nobody has used it yet.</p>
      ) : (
        <ul className="mt-3 max-h-80 divide-y divide-gray-100 overflow-y-auto">
          {views.data.map((v) => (
            <li key={v.id} className="break-words py-2 text-sm text-gray-900">
              {v.viewer ?? 'Deleted account'}
              {!claimId && (
                <>
                  {' · '}
                  <Link
                    href={`/claims/${v.claimId}`}
                    className="underline underline-offset-2"
                  >
                    {v.client ?? 'Claim without a name'}
                  </Link>
                </>
              )}
              <p className="text-xs text-gray-500">
                {formatDate(v.startedAt, true)} · {customerViewState(v)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

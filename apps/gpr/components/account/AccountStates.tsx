'use client';

import { Loader2 } from 'lucide-react';
import { apiErrorMessage } from '@/lib/account-api';
import { draftToContinue } from '@/lib/account-draft';
import { useClaimsQuery } from '@/lib/queries/claims-queries';
import type { AccountView } from './useAccountView';
import { Button, Card, Column, LinkButton, PageTitle } from './primitives';

export function AccountLoading() {
  return (
    <div className="acc-loading" role="status">
      <Loader2 className="acc-spin" aria-hidden />
      <span>Loading your account…</span>
    </div>
  );
}

export function AccountError({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) {
  return (
    <Column width={640}>
      <PageTitle>Your account</PageTitle>
      <Card title="We could not load your application">
        <p>{apiErrorMessage(error, 'Something went wrong on our side.')}</p>
        <div className="acc-actions">
          <Button onClick={onRetry}>Try again</Button>
          <LinkButton href="/claims" variant="secondary">
            Go to your claims
          </LinkButton>
        </div>
      </Card>
    </Column>
  );
}

/** No submitted application: continue the draft, or start one. */
function NoSubmittedApplication() {
  const claims = useClaimsQuery();
  if (claims.isPending) return <AccountLoading />;
  if (claims.isError)
    return (
      <AccountError
        error={claims.error}
        onRetry={() => void claims.refetch()}
      />
    );
  const draft = draftToContinue(claims.data);
  return (
    <Column width={640}>
      <PageTitle>Your account</PageTitle>
      {draft ? (
        <Card title="Your application is not finished yet">
          <p>
            {draft.count > 1
              ? `You have ${draft.count} applications you have not sent to us yet.`
              : 'You have started an application but not sent it to us yet.'}{' '}
            Once it is submitted, this is where you will follow its progress,
            see every update and upload anything we ask for.
          </p>
          <div className="acc-actions">
            <LinkButton href={`/claims/${draft.id}`}>
              Continue your application
            </LinkButton>
            {draft.count > 1 && (
              <LinkButton href="/claims" variant="secondary">
                See all your applications
              </LinkButton>
            )}
          </div>
        </Card>
      ) : (
        <Card title="No application yet">
          <p>
            There is no application on this account so far. Once you start one,
            this is where you will follow its progress, see every update and
            upload anything we ask for.
          </p>
          <div className="acc-actions">
            <LinkButton href="/claims">Start your application</LinkButton>
          </div>
        </Card>
      )}
    </Column>
  );
}

/** Renders the loading / empty / error / redirecting states of a screen. */
export function AccountStateView({
  view,
}: {
  view: Exclude<AccountView, { state: 'ready' }>;
}) {
  if (view.state === 'loading' || view.state === 'unauthenticated')
    return <AccountLoading />;
  if (view.state === 'empty') return <NoSubmittedApplication />;
  return <AccountError error={view.error} onRetry={view.retry} />;
}

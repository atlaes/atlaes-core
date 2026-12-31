'use client';

import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle } from 'lucide-react';
import { apiErrorMessage } from '@/lib/account-api';
import {
  confirmSigning,
  getSigning,
  readyToSign,
  type AccountSigning,
} from '@/lib/account-signing';
import { AccountStateView } from '@/components/account/AccountStates';
import { formatLongDate } from '@/components/account/format';
import { RequestQuestions } from '@/components/account/RequestQuestions';
import {
  BackLink,
  Button,
  Card,
  Column,
  LinkButton,
  PageTitle,
} from '@/components/account/primitives';
import {
  accountKeys,
  useAccountView,
} from '@/components/account/useAccountView';
// The confirmation box looks as on the payout pages.
import '@/components/account/payout/payout.css';

const TITLE = 'Review and sign';

/** The documents that changed after the client signed them, and no others. */
export default function SignAgainPage() {
  const params = useParams();
  const requestId = typeof params.id === 'string' ? params.id : '';
  const view = useAccountView('/account/sign/' + requestId);
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['account-signing', requestId],
    queryFn: () => getSigning(requestId),
    enabled: view.state === 'ready' && !!requestId,
    retry: false,
  });
  const [ticked, setTicked] = useState<string[]>([]);
  const sign = useMutation({
    mutationFn: (documents: string[]) => confirmSigning(requestId, documents),
    onSuccess: (signing) => {
      queryClient.setQueryData(['account-signing', requestId], signing);
      void queryClient.invalidateQueries({ queryKey: accountKeys.all });
    },
    // Replaced meanwhile: show that there is nothing to sign here any more.
    onError: () => void query.refetch(),
  });

  if (view.state !== 'ready') return <AccountStateView view={view} />;

  const signing = query.data;
  const task = view.data.openTasks.find((t) => t.id === requestId);

  if (!signing || signing.state !== 'open')
    return (
      <Column width={640}>
        <BackLink href="/account">← Back to your application</BackLink>
        <PageTitle>{TITLE}</PageTitle>
        {query.isLoading ? (
          <p role="status">Loading…</p>
        ) : signing?.state === 'signed' ? (
          <Signed signing={signing} />
        ) : (
          <Card title="There is nothing to sign here">
            <p className="acc-card-muted">
              {signing
                ? 'These documents were replaced or are no longer needed. Your application overview shows anything that still needs your attention.'
                : apiErrorMessage(
                    query.error,
                    'We could not load the documents. Please try again.'
                  )}
            </p>
            <div className="acc-actions">
              <LinkButton href="/account">Back to your application</LinkButton>
            </div>
          </Card>
        )}
      </Column>
    );

  const ids = signing.documents.map((d) => d.id);
  const chosen = ticked.filter((id) => ids.includes(id));
  const ready = readyToSign(signing, chosen);

  return (
    <Column width={640}>
      <BackLink href="/account">← Back to your application</BackLink>
      <PageTitle>{TITLE}</PageTitle>
      <form
        className="acc-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !sign.isPending) sign.mutate(chosen);
        }}
      >
        <div className="acc-task-box">
          {signing.dueDate ? (
            <p className="acc-banner-title">
              Due by {formatLongDate(signing.dueDate)}
            </p>
          ) : null}
          <p>{signing.message}</p>
        </div>

        {signing.documents.map((d) => (
          <Card key={d.id} title={d.label} as="h2" size="sm">
            {d.url ? (
              <p>
                <a
                  href={d.url}
                  target="_blank"
                  rel="noreferrer"
                  className="acc-link"
                >
                  Open the document
                </a>
              </p>
            ) : (
              <p role="alert" className="acc-error">
                This document cannot be opened. Please reload the page.
              </p>
            )}
            <label className="pay-confirm">
              <input
                type="checkbox"
                checked={chosen.includes(d.id)}
                disabled={!d.url || sign.isPending}
                onChange={(e) =>
                  setTicked(
                    e.target.checked
                      ? [...chosen, d.id]
                      : chosen.filter((id) => id !== d.id)
                  )
                }
              />
              <span>{signing.confirmationText}</span>
            </label>
          </Card>
        ))}

        {sign.isError ? (
          <p role="alert" className="acc-error">
            {apiErrorMessage(
              sign.error,
              'That did not go through. Please try again.'
            )}
          </p>
        ) : null}

        <div className="acc-footer-row">
          <Button type="submit" size="lg" disabled={!ready || sign.isPending}>
            {sign.isPending ? 'Sending…' : signing.button}
          </Button>
        </div>
      </form>

      {task ? <RequestQuestions task={task} /> : null}
    </Column>
  );
}

function Signed({ signing }: { signing: AccountSigning }) {
  return (
    <Card>
      <div className="acc-success">
        <CheckCircle className="acc-success-icon" aria-hidden />
        <div className="acc-card-body">
          <p className="acc-tl-title">
            Thank you — we have your signed documents.
          </p>
          <p className="acc-card-muted">
            We&apos;re checking them and will let you know if we need anything
            else.
          </p>
          <ul>
            {signing.documents.map((d) => (
              <li key={d.id}>
                {d.url ? (
                  <a
                    href={d.url}
                    target="_blank"
                    rel="noreferrer"
                    className="acc-link"
                  >
                    {d.label}
                  </a>
                ) : (
                  d.label
                )}
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="acc-actions">
        <LinkButton href="/account">Back to your application</LinkButton>
      </div>
    </Card>
  );
}

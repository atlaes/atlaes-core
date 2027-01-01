'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiErrorMessage } from '@/lib/account-api';
import {
  tellDiscrepancy,
  type ClarificationResult,
} from '@/lib/account-clarification';
import { AccountStateView } from '@/components/account/AccountStates';
import {
  RESULTS_KEY,
  useClarificationResults,
} from '@/components/account/clarification/Complete';
import { formatLongDate } from '@/components/account/format';
import {
  BackLink,
  Button,
  Card,
  Column,
  PageTitle,
} from '@/components/account/primitives';
import { useAccountView } from '@/components/account/useAccountView';

/** What the pension office decided about the insurance record. */
export default function ClarificationResultsPage() {
  const view = useAccountView('/account/clarification');
  const query = useClarificationResults(view.state === 'ready');
  if (view.state !== 'ready') return <AccountStateView view={view} />;
  return (
    <Column width={720}>
      <BackLink href="/account">← Back to your application</BackLink>
      <PageTitle>Your insurance record</PageTitle>
      {query.isLoading ? <p role="status">Loading…</p> : null}
      {query.isError ? (
        <p role="alert" className="acc-error">
          {apiErrorMessage(
            query.error,
            'We could not load this page. Please try again.'
          )}
        </p>
      ) : null}
      {query.data?.length === 0 ? (
        <Card>
          <p>There is no decision about your insurance record yet.</p>
        </Card>
      ) : null}
      {query.data?.map((r) => (
        <Result key={r.id} result={r} />
      ))}
    </Column>
  );
}

function Result({ result: r }: { result: ClarificationResult }) {
  const queryClient = useQueryClient();
  const [text, setText] = useState<string | null>(null);
  const tell = useMutation({
    mutationFn: () => tellDiscrepancy(r.id, text!.trim()),
    onSuccess: (results) => {
      queryClient.setQueryData(RESULTS_KEY, results);
      setText(null);
    },
  });
  const waiting = r.discrepancy && !r.discrepancy.settled;
  return (
    <Card title="The clarification is complete">
      <p>
        The German pension office has clarified your insurance record. We added
        its decision on {formatLongDate(r.endedOn)}. Processing of your refund
        application continues, and we will be in touch when there is news. You
        do not need to do anything.
      </p>
      {r.document ? (
        <p>
          <a
            href={r.document.url}
            target="_blank"
            rel="noreferrer"
            className="acc-link"
          >
            Open the decision (German)
          </a>
        </p>
      ) : null}
      {r.discrepancy ? (
        <div className="acc-task-box">
          <p className="acc-banner-title">
            {waiting
              ? 'We have your message and will get back to you.'
              : 'We looked at your message.'}
          </p>
          <p style={{ whiteSpace: 'pre-line' }}>{r.discrepancy.text}</p>
        </div>
      ) : null}
      {waiting ? null : text === null ? (
        <div className="acc-actions">
          <Button variant="secondary" onClick={() => setText('')}>
            Something does not look right
          </Button>
        </div>
      ) : (
        <form
          className="acc-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!tell.isPending) tell.mutate();
          }}
        >
          <div className="acc-field">
            <label className="acc-label" htmlFor={`discrepancy-${r.id}`}>
              What does not look right?
            </label>
            <textarea
              id={`discrepancy-${r.id}`}
              className="acc-input"
              maxLength={2000}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          {tell.isError ? (
            <p role="alert" className="acc-error">
              {apiErrorMessage(
                tell.error,
                'That did not go through. Please try again.'
              )}
            </p>
          ) : null}
          <div className="acc-actions">
            <Button type="submit" disabled={tell.isPending || !text.trim()}>
              {tell.isPending ? 'Sending…' : 'Send to our team'}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

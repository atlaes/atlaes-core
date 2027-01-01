'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { apiErrorMessage } from '@/lib/account-api';
import {
  chipKind,
  takeNextStep,
  type OtherRefunds,
  type RefundCheck,
} from '@/lib/other-refunds-api';
import {
  AccountLoading,
  AccountStateView,
} from '@/components/account/AccountStates';
import { CheckForm } from '@/components/account/other-refunds/CheckForm';
import {
  useOtherRefunds,
  useOtherRefundsAction,
} from '@/components/account/other-refunds/useOtherRefunds';
import {
  BackLink,
  Button,
  Card,
  Column,
  PageTitle,
  StatusChip,
} from '@/components/account/primitives';
import { useAccountView } from '@/components/account/useAccountView';

export default function OtherRefundsPage() {
  return (
    <Suspense fallback={<AccountLoading />}>
      <Content />
    </Suspense>
  );
}

function Content() {
  const view = useAccountView('/account/other-refunds');
  const claimId = view.state === 'ready' ? view.data.caseId : '';
  const query = useOtherRefunds(claimId);
  const params = useSearchParams();
  // A new form after each request that went through.
  const [sent, setSent] = useState(0);
  if (view.state !== 'ready') return <AccountStateView view={view} />;
  if (query.isLoading) return <AccountLoading />;
  const data = query.data;
  if (!data)
    return (
      <Column width={640}>
        <BackLink href="/account">← Back to your application</BackLink>
        <Card>
          <p>
            {query.isError
              ? apiErrorMessage(query.error, 'This could not be loaded.')
              : 'There is nothing to check at the moment.'}
          </p>
        </Card>
      </Column>
    );
  return (
    <Column width={640}>
      <BackLink href="/account">← Back to your application</BackLink>
      <PageTitle>{data.text.section}</PageTitle>
      {sent ? <p role="status">Thank you. We have received this.</p> : null}
      {data.checks.map((c) => (
        <Check
          key={c.id}
          check={c}
          data={data}
          claimId={claimId}
          open={params.get('check') === c.id}
          onSent={() => setSent((n) => n + 1)}
        />
      ))}
      {data.canAsk ? (
        <Card title={data.card?.title ?? data.text.another}>
          {data.card?.paragraphs.map((p) => (
            <p key={p}>{p}</p>
          ))}
          <CheckForm
            key={sent}
            claimId={claimId}
            data={data}
            help={params.get('help') === '1' && !data.checks.length}
            onSent={() => setSent((n) => n + 1)}
          />
        </Card>
      ) : null}
    </Column>
  );
}

function Check({
  check: c,
  data,
  claimId,
  open,
  onSent,
}: {
  check: RefundCheck;
  data: OtherRefunds;
  claimId: string;
  open: boolean;
  onSent: () => void;
}) {
  const next = useOtherRefundsAction();
  const [adding, setAdding] = useState(open && c.stage === 'more_information');
  return (
    <Card title={c.employer ?? 'Another German pension'}>
      <p>
        <StatusChip kind={chipKind(c.stage)}>{c.label}</StatusChip>
      </p>
      {c.heading && c.heading !== c.label ? (
        <p className="acc-tl-title">{c.heading}</p>
      ) : null}
      {c.paragraphs.map((p, i) => (
        <p key={i} style={{ whiteSpace: 'pre-line' }}>
          {p}
        </p>
      ))}
      {c.line ? <p>{c.line}</p> : null}
      {c.nextStepWanted ? (
        <p>Thank you. We&apos;ll contact you about the next step.</p>
      ) : null}
      {c.files.length ? (
        <p className="acc-card-muted">Your documents: {c.files.join(', ')}</p>
      ) : null}
      <div className="acc-actions">
        {c.canTakeNextStep ? (
          <Button
            disabled={next.isPending}
            onClick={() => next.mutate(() => takeNextStep(c.id))}
          >
            I want to take the next step
          </Button>
        ) : null}
        {c.canAdd && !adding ? (
          <Button variant="secondary" onClick={() => setAdding(true)}>
            Upload additional documents
          </Button>
        ) : null}
      </div>
      {next.isError ? (
        <p role="alert" className="acc-error">
          {apiErrorMessage(next.error, 'Please try again.')}
        </p>
      ) : null}
      {adding && c.canAdd ? (
        <CheckForm
          claimId={claimId}
          data={data}
          checkId={c.id}
          onSent={() => {
            setAdding(false);
            onSent();
          }}
        />
      ) : null}
    </Card>
  );
}

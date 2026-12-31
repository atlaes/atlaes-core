'use client';

import { apiErrorMessage, type AccountCase } from '@/lib/account-api';
import {
  PAGE,
  checkLink,
  chipKind,
  homeSection,
  maybeLater,
  type OtherRefunds,
} from '@/lib/other-refunds-api';
import {
  Button,
  Card,
  Column,
  LinkButton,
  StatusChip,
  TextLink,
} from '@/components/account/primitives';
import { useOtherRefunds, useOtherRefundsAction } from './useOtherRefunds';

/**
 * Home page, below the application. Shows nothing while it loads or fails:
 * it must never stand in the way of the refund application.
 */
export function OtherRefundsSection({ account }: { account: AccountCase }) {
  const { data } = useOtherRefunds(account.caseId);
  const show = homeSection(data, account);
  if (!data || !show) return null;
  return (
    <div style={{ marginTop: 28 }}>
      <Column>
        <Section account={account} data={data} show={show} />
      </Column>
    </div>
  );
}

function Section({
  account,
  data,
  show,
}: {
  account: AccountCase;
  data: OtherRefunds;
  show: NonNullable<ReturnType<typeof homeSection>>;
}) {
  const later = useOtherRefundsAction();
  const { text, card } = data;
  if (show === 'checks')
    return (
      <Card title={text.section}>
        {data.checks.map((c) => (
          <div key={c.id} className="acc-card-body">
            <p className="acc-tl-title">
              {c.employer ?? 'Another German pension'}{' '}
              <StatusChip kind={chipKind(c.stage)}>{c.label}</StatusChip>
            </p>
            {c.line ? <p className="acc-card-muted">{c.line}</p> : null}
            {c.stage === 'in_review' ? null : (
              <TextLink href={`${PAGE}?check=${c.id}`}>{checkLink(c)}</TextLink>
            )}
          </div>
        ))}
        <TextLink href={PAGE}>
          {data.canAsk ? text.another : 'View all checks'}
        </TextLink>
      </Card>
    );
  if (show === 'later' || !card)
    return (
      <Card title={text.section} size="sm">
        <p className="acc-card-muted">
          {text.laterLine} <TextLink href={PAGE}>{text.button}</TextLink>
        </p>
      </Card>
    );
  return (
    <Card title={text.section}>
      <p className="acc-tl-title">{card.title}</p>
      {card.paragraphs.map((p) => (
        <p key={p}>{p}</p>
      ))}
      <ul className="acc-timeline">
        {text.ticks.map((t) => (
          <li key={t}>✓ {t}</li>
        ))}
      </ul>
      <div className="acc-actions">
        <LinkButton href={PAGE}>{text.button}</LinkButton>
        <LinkButton href={`${PAGE}?help=1`} variant="secondary">
          {text.noPayslip}
        </LinkButton>
        <Button
          variant="secondary"
          disabled={later.isPending}
          onClick={() => later.mutate(() => maybeLater(account.caseId))}
        >
          {text.later}
        </Button>
      </div>
      {later.isError ? (
        <p role="alert" className="acc-error">
          {apiErrorMessage(later.error, 'Please try again.')}
        </p>
      ) : null}
    </Card>
  );
}

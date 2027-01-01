'use client';

import { useQuery } from '@tanstack/react-query';
import {
  getClarificationResults,
  isNews,
  RESULTS_HREF,
} from '@/lib/account-clarification';
import { Card, LinkButton } from '../primitives';

export const RESULTS_KEY = ['account-clarification', 'results'];

export const useClarificationResults = (enabled = true) =>
  useQuery({
    queryKey: RESULTS_KEY,
    queryFn: getClarificationResults,
    enabled,
    retry: false,
  });

/** On the overview for some weeks; nothing without a decision. */
export function ClarificationComplete() {
  const { data } = useClarificationResults();
  const today = new Date().toLocaleDateString('en-CA', {
    timeZone: 'Europe/Berlin',
  });
  if (!data?.some((r) => isNews(r, today))) return null;
  return (
    <Card title="The clarification of your insurance record is complete">
      <p>
        You can read the decision of the German pension office in your account.
        Processing of your refund application continues, and we will be in touch
        when there is news.
      </p>
      <div className="acc-actions">
        <LinkButton href={RESULTS_HREF} variant="secondary">
          See the decision
        </LinkButton>
      </div>
    </Card>
  );
}

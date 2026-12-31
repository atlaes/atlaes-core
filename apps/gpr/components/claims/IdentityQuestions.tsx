'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatLongDate } from '@/components/account/format';
import { moreTimeRange } from '@/lib/account-requests';
import { apiErrorMessage } from '@/lib/api';
import claimsApi, { type IdentityQuestionsState } from '@/lib/claims-api';
import { claimsKeys } from '@/lib/queries/claims-queries';
import ErrorNotice from './ErrorNotice';
import { IDENTITY_QUESTIONS_COPY as COPY } from './identity-questions-copy';

const today = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });

/**
 * Below the identity step of an order. Nothing while the step is not open;
 * a failed load only hides it, the step itself still works.
 */
export default function IdentityQuestions({ claimId }: { claimId: string }) {
  const queryClient = useQueryClient();
  const key = [...claimsKeys.detail(claimId), 'identity-questions'];
  const query = useQuery({
    queryKey: key,
    queryFn: () => claimsApi.getIdentityQuestions(claimId),
  });
  const show = (state: IdentityQuestionsState) =>
    queryClient.setQueryData(key, state);
  const [message, setMessage] = useState('');
  const [date, setDate] = useState('');
  const help = useMutation({
    mutationFn: () => claimsApi.askIdentityHelp(claimId, message.trim()),
    onSuccess: (state) => {
      setMessage('');
      show(state);
    },
  });
  const time = useMutation({
    mutationFn: () => claimsApi.askIdentityMoreTime(claimId, date),
    onSuccess: show,
  });
  const state = query.data;
  if (!state?.open) return null;
  const range = moreTimeRange(today(), state.moreTimeUntil);
  return (
    <section className="claims-info-box claims-resend">
      <h3>{COPY.heading}</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          help.mutate();
        }}
      >
        <h4>{COPY.helpTitle}</h4>
        {state.helpAskedAt && (
          <p role="status">
            {COPY.helpAsked(formatLongDate(state.helpAskedAt))}
          </p>
        )}
        <label className="claims-label" htmlFor="identity-help">
          {COPY.helpLabel}
        </label>
        <textarea
          id="identity-help"
          className="claims-input"
          rows={3}
          maxLength={2000}
          value={message}
          disabled={help.isPending}
          onChange={(e) => setMessage(e.target.value)}
        />
        <ErrorNotice
          message={
            help.isError ? apiErrorMessage(help.error, COPY.failed) : null
          }
        />
        <button
          type="submit"
          className="claims-btn claims-btn-secondary"
          disabled={help.isPending}
        >
          {help.isPending ? COPY.sending : COPY.helpButton}
        </button>
      </form>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (date) time.mutate();
        }}
      >
        <h4>{COPY.timeTitle}</h4>
        {state.expectedDate && (
          <p role="status">
            {COPY.expected(formatLongDate(state.expectedDate))}
          </p>
        )}
        {range ? (
          <>
            <label className="claims-label" htmlFor="identity-more-time">
              {COPY.timeLabel}
            </label>
            <input
              id="identity-more-time"
              type="date"
              required
              className="claims-input"
              min={range.min}
              max={range.max}
              value={date}
              disabled={time.isPending}
              onChange={(e) => setDate(e.target.value)}
            />
            <ErrorNotice
              message={
                time.isError ? apiErrorMessage(time.error, COPY.failed) : null
              }
            />
            <button
              type="submit"
              className="claims-btn claims-btn-secondary"
              disabled={!date || time.isPending}
            >
              {time.isPending ? COPY.saving : COPY.timeButton}
            </button>
          </>
        ) : (
          <p>{COPY.noTime}</p>
        )}
      </form>
    </section>
  );
}

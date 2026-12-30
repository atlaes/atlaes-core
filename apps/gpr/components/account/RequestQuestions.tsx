'use client';

import { useState } from 'react';
import { apiErrorMessage, type AccountOpenTask } from '@/lib/account-api';
import { moreTimeRange } from '@/lib/account-requests';
import { formatLongDate } from './format';
import { Button, Card } from './primitives';
import { useTaskQuestionMutation } from './useAccountView';

const today = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });

const FAILED = 'That did not go through. Please try again.';

/** "I need help" and "I need more time", for this one request. */
export function RequestQuestions({ task }: { task: AccountOpenTask }) {
  return (
    <>
      <NeedHelp task={task} />
      {/* Nothing to wait for once the answer is here. */}
      {task.receivedAt ? null : <NeedTime task={task} />}
    </>
  );
}

function NeedHelp({ task }: { task: AccountOpenTask }) {
  const ask = useTaskQuestionMutation(task.id);
  const [message, setMessage] = useState('');
  return (
    <div id="help">
      <Card title="I need help" as="h3" size="sm">
        {ask.isSuccess ? (
          <p role="status">
            Thank you, we received your question and will get back to you.
          </p>
        ) : (
          <form
            className="acc-form"
            onSubmit={(e) => {
              e.preventDefault();
              ask.mutate({ message });
            }}
          >
            {task.helpAskedAt ? (
              <p className="acc-card-muted">
                You asked us for help on {formatLongDate(task.helpAskedAt)}.
                We&apos;ll get back to you.
              </p>
            ) : null}
            <div className="acc-field">
              <label htmlFor="help-message" className="acc-label">
                What is unclear?{' '}
                <span className="acc-label-opt">(optional)</span>
              </label>
              <textarea
                id="help-message"
                rows={3}
                maxLength={2000}
                className="acc-input"
                value={message}
                disabled={ask.isPending}
                onChange={(e) => setMessage(e.target.value)}
              />
            </div>
            {ask.isError ? (
              <p role="alert" className="acc-error">
                {apiErrorMessage(ask.error, FAILED)}
              </p>
            ) : null}
            <div className="acc-actions">
              <Button
                type="submit"
                variant="secondary"
                disabled={ask.isPending}
              >
                {ask.isPending ? 'Sending…' : 'Ask for help'}
              </Button>
            </div>
          </form>
        )}
      </Card>
    </div>
  );
}

function NeedTime({ task }: { task: AccountOpenTask }) {
  const ask = useTaskQuestionMutation(task.id);
  const [date, setDate] = useState('');
  const range = moreTimeRange(today(), task.moreTimeUntil);
  return (
    <div id="more-time">
      <Card title="I need more time" as="h3" size="sm">
        <form
          className="acc-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (date) ask.mutate({ expectedDate: date });
          }}
        >
          {task.expectedDate ? (
            <p role="status" className="acc-card-muted">
              You told us you need until {formatLongDate(task.expectedDate)}.
            </p>
          ) : null}
          {range ? (
            <>
              <div className="acc-field">
                <label htmlFor="more-time-date" className="acc-label">
                  When do you expect to have it?
                </label>
                <input
                  id="more-time-date"
                  type="date"
                  required
                  min={range.min}
                  max={range.max}
                  className="acc-input"
                  value={date}
                  disabled={ask.isPending}
                  onChange={(e) => setDate(e.target.value)}
                />
              </div>
              {ask.isError ? (
                <p role="alert" className="acc-error">
                  {apiErrorMessage(ask.error, FAILED)}
                </p>
              ) : null}
              <div className="acc-actions">
                <Button
                  type="submit"
                  variant="secondary"
                  disabled={ask.isPending || !date}
                >
                  {ask.isPending ? 'Saving…' : 'Save this date'}
                </Button>
              </div>
            </>
          ) : (
            <p>
              A later date cannot be chosen here. Please use “I need help” and
              tell us what is missing.
            </p>
          )}
        </form>
      </Card>
    </div>
  );
}

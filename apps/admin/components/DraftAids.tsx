'use client';

import type { ClientUpdateCase } from '@/lib/client-emails-api';
import { promiseHint, promisedDates, putPromise } from '@/lib/promise-rules';
import { Button, Field, formatDate, inputClass } from '@/components/ui';

/** What the pension office said last, beside the draft. For the team only. */
export function LatestCallNote({ data }: { data: ClientUpdateCase }) {
  const call = data.latestCall;
  if (!call) return null;
  const action = data.case.nextOfficeAction;
  return (
    <section className="space-y-1 rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-sm">
      <h3 className="font-semibold text-gray-900">
        Last call to the pension office
      </h3>
      <p className="text-xs text-gray-500">
        {formatDate(call.date)} · {call.caller ?? 'unknown caller'} ·{' '}
        {call.reached
          ? call.uncertain
            ? 'an estimate or not certain'
            : 'office reached'
          : 'nobody reached'}
      </p>
      <p className="whitespace-pre-line text-gray-700">{call.note}</p>
      <p className="text-xs text-gray-500">
        Internal note: do not copy it into an e-mail.
      </p>
      {call.sentence && (
        <p className="text-gray-900">
          <span className="text-gray-500">Proposed for the client: </span>
          {call.sentence}
          {call.told && (
            <span className="text-gray-500"> (an update went out since)</span>
          )}
        </p>
      )}
      {action && action.status !== 'done' && (
        <p className="text-gray-700">
          <span className="text-gray-500">Next with the office: </span>
          {action.label}, {formatDate(action.dueDate)}
        </p>
      )}
    </section>
  );
}

/** The date of the next update. It lives in the text; this field edits it. */
export function PromisedDate({
  id,
  body,
  data,
  onBody,
}: {
  id: string;
  body: string;
  data: ClientUpdateCase;
  onBody: (body: string) => void;
}) {
  const dates = promisedDates(body);
  const date = dates.length === 1 ? dates[0] : '';
  const next = data.nextUpdate;
  const action = data.case.nextOfficeAction;
  return (
    <div className="space-y-1">
      <Field
        label="Next customer update"
        htmlFor={id}
        hint={promiseHint(body, { current: data.case.nextClientUpdateDue })}
      >
        <input
          id={id}
          type="date"
          value={date}
          max={next?.latest}
          disabled={!dates.length}
          onChange={(e) =>
            e.target.value && onBody(putPromise(body, e.target.value))
          }
          className={`${inputClass} max-w-[200px]`}
        />
      </Field>
      {next && (
        <p className="text-xs text-gray-500">
          {formatDate(next.suggested)}: Suggested based on the current
          processing stage.
          {!!dates.length && date !== next.suggested && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onBody(putPromise(body, next.suggested))}
            >
              Use this date
            </Button>
          )}
        </p>
      )}
      {action && action.status !== 'done' && (
        <p className="text-xs text-gray-500">
          Next pension office follow-up: {formatDate(action.dueDate)}
        </p>
      )}
    </div>
  );
}

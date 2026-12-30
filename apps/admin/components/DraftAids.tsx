'use client';

import type { ClientUpdateCase } from '@/lib/client-emails-api';
import {
  choosePromise,
  promiseView,
  tickDate,
  type PromiseForm,
} from '@/lib/promise-rules';
import { todayBerlin } from '@/components/PrivacyRequestsCard';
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

/**
 * Which date in an e-mail is our next update, and one tick for each other
 * day ahead. The server asks for the same (services/client-updates/promise).
 */
export function PromisedDate({
  id,
  subject,
  body,
  form,
  next,
  schedule,
  action,
  onChange,
}: {
  id: string;
  subject: string;
  body: string;
  form: PromiseForm;
  next: { current: string | null; ended: boolean };
  schedule?: ClientUpdateCase['nextUpdate'];
  action?: ClientUpdateCase['case']['nextOfficeAction'];
  onChange: (form: PromiseForm, body: string) => void;
}) {
  const view = promiseView(form, { subject, body }, next, todayBerlin());
  const choose = (iso: string) => {
    const changed = choosePromise(form, body, iso);
    onChange(changed.form, changed.body);
  };
  return (
    <div className="space-y-2">
      <Field label="Next update promised by" htmlFor={id} hint={view.hint}>
        <input
          id={id}
          type="date"
          value={view.date}
          max={schedule?.latest}
          disabled={next.ended}
          onChange={(e) => choose(e.target.value)}
          className={`${inputClass} max-w-[200px]`}
        />
      </Field>
      {schedule && !next.ended && (
        <p className="text-xs text-gray-500">
          {formatDate(schedule.suggested)}: Suggested based on the current
          processing stage.
          {view.date !== schedule.suggested && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => choose(schedule.suggested)}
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
      {!!view.others.length && (
        <fieldset className="space-y-1">
          <legend className="text-xs font-medium text-gray-700">
            Other dates in this e-mail
          </legend>
          {view.others.map((other) => (
            <label key={other.iso} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={other.ticked}
                onChange={(e) =>
                  onChange(tickDate(form, other.iso, e.target.checked), body)
                }
              />
              <span>
                {other.label}: This date is not our next update
                {other.likePromise && (
                  <span className="block text-xs text-amber-800">
                    The sentence reads as if it were. Check it.
                  </span>
                )}
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}

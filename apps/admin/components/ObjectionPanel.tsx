'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  getObjection,
  saveObjection,
  type ObjectionView,
} from '@/lib/objections-api';
import {
  OUTCOME_LABELS,
  REVIEW_LABELS,
  agreementBody,
  agreementMissing,
  objectionActions,
  outcomeBody,
  reviewBody,
  updatesText,
  type ObjectionAction,
  type ObjectionOutcome,
  type ReviewDecision,
} from '@/lib/objection-rules';
import type { TaskPerson } from '@/lib/staff-tasks-api';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  formatDate,
  inputClass,
} from '@/components/ui';

const todayBerlin = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
const nameOf = (p: TaskPerson | null) =>
  p ? (p.name ?? p.email) : 'Former staff member';

const BUTTONS: Record<ObjectionAction, string> = {
  agreement: 'Record the client’s agreement',
  start: 'Start the updates to the client',
  review: 'Decide the review',
  outcome: 'Record the outcome',
  reopen: 'The outcome was a mistake',
};
const STATES = {
  preparing: 'In preparation, not filed',
  pending: 'Pending with the pension office',
  resolved: 'Finished',
  cancelled: 'Not filed: the entry was taken back',
} as const;

/**
 * The objection of a recorded rejection: what the client agreed to, the
 * updates while it is pending, the one review and the outcome. The filing
 * itself is recorded with "Decide on an objection" above.
 */
export function ObjectionPanel({
  rejectionId,
  onChanged,
}: {
  rejectionId: string;
  onChanged: () => void;
}) {
  // The key is refreshed with the rejection.
  const query = useQuery({
    queryKey: ['admin-rejections', 'objection', rejectionId],
    queryFn: () => getObjection(rejectionId),
  });
  const [form, setForm] = useState<ObjectionAction | null>(null);
  if (query.isLoading) return <Spinner />;
  const v = query.data;
  if (!v)
    return (
      <ErrorText error={query.error} fallback="Could not load the objection" />
    );
  const actions = objectionActions(v);
  const o = v.objection;
  if (!o && !actions.length) return null;
  const rows: [string, string | null][] = o
    ? [
        [
          'Status',
          o.state === 'cancelled' && o.outcome
            ? STATES.resolved
            : STATES[o.state],
        ],
        [
          'Client agreed',
          o.agreement &&
            `${formatDate(o.agreement.on)}, recorded by ${nameOf(o.agreement.by)}`,
        ],
        ['Explained', o.agreement?.scope ?? null],
        ['Costs', o.agreement?.costs ?? null],
        [
          'Updates',
          o.state === 'pending' ? updatesText(v.updates, formatDate) : null,
        ],
        [
          'Review',
          o.review.decision
            ? `${REVIEW_LABELS[o.review.decision]}: ${o.review.note} · ${nameOf(o.review.by)}`
            : o.review.on &&
              (o.review.opened
                ? 'Due now'
                : `Once, on ${formatDate(o.review.on)}`),
        ],
        [
          'Outcome',
          o.outcome &&
            `${OUTCOME_LABELS[o.outcome.value]}, ${formatDate(o.outcome.on)} · ${nameOf(o.outcome.by)}`,
        ],
        ['Note', o.outcome?.note ?? null],
      ]
    : [];
  return (
    <div className="space-y-3 border-t border-gray-100 pt-3">
      <h4 className="text-sm font-medium text-gray-900">Objection</h4>
      {o && (
        <dl className="grid grid-cols-[130px_1fr] gap-x-3 gap-y-1 text-sm">
          {rows
            .filter(([, value]) => value)
            .map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-gray-500">{label}</dt>
                <dd className="whitespace-pre-wrap break-words">{value}</dd>
              </div>
            ))}
        </dl>
      )}
      {v.canStart && (
        <p className="text-sm text-gray-600">
          No updates are prepared for this objection yet.
        </p>
      )}
      {agreementMissing(v) && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          It is not recorded that the client agreed to the objection and its
          costs.
        </p>
      )}
      {form ? (
        <ActionForm
          key={form}
          action={form}
          rejectionId={rejectionId}
          view={v}
          onClose={() => setForm(null)}
          onSaved={() => {
            setForm(null);
            onChanged();
          }}
        />
      ) : (
        actions.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {actions.map((a) => (
              <Button
                key={a}
                size="sm"
                variant={a === 'review' ? 'primary' : 'secondary'}
                onClick={() => setForm(a)}
              >
                {a === 'agreement' && o?.agreement
                  ? 'Change the agreement'
                  : BUTTONS[a]}
              </Button>
            ))}
          </div>
        )
      )}
    </div>
  );
}

const HINTS: Record<ObjectionAction, string> = {
  agreement:
    'This does not record a filing. For that, choose “Objection submitted” with the day and the proof.',
  start:
    'A draft for the client is written now. Nothing is sent until somebody sends it.',
  review:
    'Nothing is sent to the pension office. If you decide to ask, log the enquiry under “DRV calls”.',
  outcome:
    'Ends the updates and the review. For “withdrawn” the client’s account shows “Objection withdrawn” at once, for “other” it shows “Update on your objection”, if the client was told of the objection; your note is not shown there. If an objection is filed again later, choose “Objection submitted” once more. Deadlines, requests and the date promised to the client stay. Record the new decision itself from its letter.',
  reopen: 'The updates and an open review go on.',
};

function ActionForm({
  action,
  rejectionId,
  view: { objection: o },
  onSaved,
  onClose,
}: {
  action: ObjectionAction;
  rejectionId: string;
  view: ObjectionView;
  onSaved: () => void;
  onClose: () => void;
}) {
  const today = todayBerlin();
  const [date, setDate] = useState(
    action === 'agreement' ? (o?.agreement?.on ?? '') : ''
  );
  const [choice, setChoice] = useState('');
  const [note, setNote] = useState(
    action === 'agreement' ? (o?.agreement?.scope ?? '') : ''
  );
  const [costs, setCosts] = useState(o?.agreement?.costs ?? '');
  const version = o?.version ?? 0;
  const body: object | null = {
    agreement: () =>
      agreementBody(
        { agreedOn: date, scope: note, costs },
        o?.version ?? null,
        today
      ),
    start: () => ({}),
    review: () =>
      reviewBody({ decision: choice as ReviewDecision | '', note }, version),
    outcome: () =>
      outcomeBody(
        { outcome: choice as ObjectionOutcome | '', decidedOn: date, note },
        version,
        o?.filedOn ?? null,
        today
      ),
    reopen: () => (note.trim() ? { version, reason: note.trim() } : null),
  }[action]();
  const save = useMutation({
    mutationFn: () => saveObjection(rejectionId, action, body!),
    onSuccess: onSaved,
  });
  const id = (name: string) => `objection-${rejectionId}-${name}`;
  const choices =
    action === 'review'
      ? REVIEW_LABELS
      : action === 'outcome'
        ? OUTCOME_LABELS
        : null;
  const noteLabel = {
    agreement: 'What was explained: scope and options',
    start: null,
    review: 'Why',
    outcome: choice === 'other' ? 'What happened' : 'Note (optional)',
    reopen: 'Why',
  }[action];
  return (
    <form
      className="space-y-3 rounded-md bg-gray-50 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (body && !save.isPending) save.mutate();
      }}
    >
      {choices && (
        <Field
          label={action === 'review' ? 'Decision' : 'Outcome'}
          htmlFor={id('choice')}
        >
          <select
            id={id('choice')}
            className={inputClass}
            value={choice}
            onChange={(e) => setChoice(e.target.value)}
          >
            <option value="">Choose…</option>
            {Object.entries(choices).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      )}
      {(action === 'agreement' || action === 'outcome') && (
        <Field
          label={
            action === 'agreement'
              ? 'The client agreed on'
              : 'Day of the outcome'
          }
          htmlFor={id('date')}
        >
          <input
            id={id('date')}
            type="date"
            max={today}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={inputClass}
          />
        </Field>
      )}
      {noteLabel && (
        <Field label={noteLabel} htmlFor={id('note')}>
          <textarea
            id={id('note')}
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className={inputClass}
          />
        </Field>
      )}
      {action === 'agreement' && (
        <Field label="Costs, or that there are none" htmlFor={id('costs')}>
          <textarea
            id={id('costs')}
            rows={2}
            value={costs}
            onChange={(e) => setCosts(e.target.value)}
            className={inputClass}
          />
        </Field>
      )}
      <p className="text-xs text-gray-500">{HINTS[action]}</p>
      <div className="flex gap-2">
        <Button
          type="submit"
          variant="primary"
          disabled={!body || save.isPending}
        >
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </form>
  );
}

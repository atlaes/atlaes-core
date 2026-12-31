'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  currentValue,
  evidenceOf,
  FACT_LABELS,
  factText,
  KIND_LABELS,
  otherReading,
  PERSON_LABELS,
  readingHints,
  STATE_LABELS,
} from '@/lib/letter-review-rules';
import {
  decideFact,
  reviewKey,
  type FactField,
  type FactView,
  type LetterReview,
  type RequestItem,
} from '@/lib/letter-review-api';
import {
  Button,
  ErrorText,
  Field,
  Pill,
  formatDate,
  inputClass,
} from '@/components/ui';

type LetterField = Exclude<FactField, 'case'>;
const date = (iso: string) => formatDate(iso);
const empty = (field: LetterField) => (field === 'requests' ? [] : null);

export function useDecideFact(letterId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: Parameters<typeof decideFact>[1]) =>
      decideFact(letterId, input),
    onSuccess: (review) => {
      qc.setQueryData(reviewKey(letterId), review);
      qc.invalidateQueries({ queryKey: ['admin-letters'] });
      qc.invalidateQueries({ queryKey: ['staff-tasks'] });
      // A corrected kind may open or close the question of a rejection.
      qc.invalidateQueries({ queryKey: ['admin-rejections'] });
    },
  });
}

/**
 * The values read from the letter. Each is a suggestion until a person
 * confirms or corrects it; nothing is sent or dated for the client here.
 */
export function LetterFacts({
  letterId,
  review,
  open,
  onPage,
}: {
  letterId: string;
  review: LetterReview;
  open: boolean;
  onPage: (page: number) => void;
}) {
  const hints = readingHints(review.reading, review.claimOffice);
  const forms = review.reading?.forms ?? [];
  return (
    <section className="space-y-3">
      <h3 className="text-xs font-medium uppercase tracking-wide text-gray-500">
        What the letter says
      </h3>
      <p className="text-xs text-gray-500">
        Read by the platform. Confirm or correct each value: a confirmed
        deadline is shown on the staff task, nothing goes to the client.
      </p>
      <ul className="divide-y divide-gray-100">
        {(Object.keys(FACT_LABELS) as LetterField[]).map((field) => {
          const fact = review.facts.find((f) => f.field === field);
          return (
            fact && (
              <FactRow
                key={field}
                letterId={letterId}
                field={field}
                fact={fact}
                review={review}
                // Also after the letter was handled: the answer goes out then,
                // and the date on it orders the deadlines of open actions.
                editable={
                  open || field === 'reply_date' || field === 'issue_date'
                }
                onPage={onPage}
              />
            )
          );
        })}
      </ul>
      {forms.length > 0 && (
        <p className="text-sm text-gray-700">
          Form numbers in the letter:{' '}
          {forms
            .map(
              (f) =>
                `${f.number}${f.version ? ` (version ${f.version})` : ''}, page ${f.page}`
            )
            .join('; ')}
        </p>
      )}
      {hints.map((h) => (
        <p
          key={h}
          className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          {h}
        </p>
      ))}
    </section>
  );
}

function FactRow({
  letterId,
  field,
  fact,
  review,
  editable,
  onPage,
}: {
  letterId: string;
  field: LetterField;
  fact: FactView;
  review: LetterReview;
  editable: boolean;
  onPage: (page: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const save = useDecideFact(letterId);
  const value = currentValue(fact);
  const last = fact.history[0];
  const other = otherReading(fact, date);
  return (
    <li className="space-y-1.5 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-gray-500">{FACT_LABELS[field]}</span>
        {fact.decided
          ? field !== 'reply_date' && (
              <Pill tone="good">
                {fact.decided.corrected ? 'Corrected' : 'Confirmed'}
              </Pill>
            )
          : field !== 'reply_date' && <Pill tone="wait">Not confirmed</Pill>}
      </div>
      {field === 'requests' && Array.isArray(value) && value.length > 0 ? (
        <ul className="list-disc space-y-0.5 pl-5">
          {(value as RequestItem[]).map((r, i) => (
            <li key={i}>
              <strong className="font-medium">{r.item}</strong> ·{' '}
              {PERSON_LABELS[r.person] ?? r.person} ·{' '}
              {r.mandatory ? 'required' : 'optional'}
              {r.needs.length > 0 && ` · ${r.needs.join(', ')}`}
            </li>
          ))}
        </ul>
      ) : (
        <p className="font-medium text-gray-900">
          {factText(field, value, date)}
        </p>
      )}
      {other && (
        <p className="text-xs text-gray-600">
          The platform reads: {other}. The confirmed value stays until you
          correct it.
        </p>
      )}
      {evidenceOf(field, review.reading).map((e, i) => (
        <p key={i} className="text-xs text-gray-600">
          <button
            type="button"
            onClick={() => onPage(e.page)}
            className="font-medium text-brand-dark hover:underline"
          >
            Page {e.page}
          </button>{' '}
          “{e.sentence}”
        </p>
      ))}
      {last && (
        <p className="text-xs text-gray-500">
          {last.by ?? 'Staff'}, {formatDate(last.at, true)}
          {last.note ? `: ${last.note}` : ''}
        </p>
      )}
      {editable && !editing && (
        <div className="flex gap-2">
          {!fact.decided && field !== 'reply_date' && (
            <Button
              size="sm"
              disabled={save.isPending}
              onClick={() =>
                save.mutate({ field, value: fact.suggested ?? empty(field) })
              }
            >
              Confirm
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            {field === 'reply_date' ? 'Enter the date' : 'Correct'}
          </Button>
        </div>
      )}
      {editing && (
        <FactForm
          field={field}
          value={value}
          offices={review.offices}
          busy={save.isPending}
          onCancel={() => setEditing(false)}
          onSave={(v, note) =>
            save.mutate(
              { field, value: v, note },
              { onSuccess: () => setEditing(false) }
            )
          }
        />
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </li>
  );
}

function FactForm({
  field,
  value,
  offices,
  busy,
  onCancel,
  onSave,
}: {
  field: LetterField;
  value: unknown;
  offices: string[];
  busy: boolean;
  onCancel: () => void;
  onSave: (value: unknown, note: string | null) => void;
}) {
  const [draft, setDraft] = useState<unknown>(value ?? empty(field));
  const [note, setNote] = useState('');
  const text = typeof draft === 'string' ? draft : '';
  const options: [string, string][] | null =
    field === 'kind'
      ? Object.entries(KIND_LABELS)
      : field === 'state'
        ? Object.entries(STATE_LABELS)
        : field === 'office'
          ? offices.map((o): [string, string] => [o, o])
          : null;
  const items = Array.isArray(draft) ? (draft as RequestItem[]) : [];
  const change = (i: number, set: Partial<RequestItem>) =>
    setDraft(items.map((r, n) => (n === i ? { ...r, ...set } : r)));
  // Kind and state always have a value; the others can be missing.
  const ready =
    field === 'requests'
      ? items.every((r) => r.item.trim())
      : field === 'kind' || field === 'state' || field === 'reply_date'
        ? !!text
        : true;
  return (
    <div className="space-y-3 rounded-md border border-gray-200 p-3">
      {field === 'requests' ? (
        <div className="space-y-2">
          {items.map((r, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <input
                aria-label={`Item ${i + 1}`}
                value={r.item}
                onChange={(e) => change(i, { item: e.target.value })}
                className={`${inputClass} sm:w-56`}
              />
              <select
                aria-label={`For whom, item ${i + 1}`}
                value={r.person}
                onChange={(e) => change(i, { person: e.target.value })}
                className={`${inputClass} sm:w-40`}
              >
                {Object.entries(PERSON_LABELS).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={r.mandatory}
                  onChange={(e) => change(i, { mandatory: e.target.checked })}
                />
                Required
              </label>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setDraft(items.filter((_, n) => n !== i))}
              >
                Remove
              </Button>
            </div>
          ))}
          <Button
            size="sm"
            onClick={() =>
              setDraft([
                ...items,
                { item: '', person: 'client', mandatory: true, needs: [] },
              ])
            }
          >
            Add an item
          </Button>
        </div>
      ) : options ? (
        <select
          aria-label={FACT_LABELS[field]}
          value={text}
          onChange={(e) => setDraft(e.target.value || null)}
          className={inputClass}
        >
          {(field === 'office' || !text) && (
            <option value="">
              {field === 'office' ? 'Not in the letter' : 'Choose…'}
            </option>
          )}
          {options.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      ) : (
        <div>
          <input
            type="date"
            aria-label={FACT_LABELS[field]}
            value={text}
            onChange={(e) => setDraft(e.target.value || null)}
            className={inputClass}
          />
          {field !== 'reply_date' && (
            <p className="mt-1 text-xs text-gray-500">
              Leave it empty when the letter names no date.
            </p>
          )}
        </div>
      )}
      <Field label="Note" htmlFor={`fact-note-${field}`}>
        <input
          id={`fact-note-${field}`}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className={inputClass}
        />
      </Field>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={!ready || busy}
          onClick={() => onSave(draft, note.trim() || null)}
        >
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

'use client';

import type { ReactNode } from 'react';
import {
  ACTIVITIES,
  MONTH_NAMES,
  dateParts,
  dateWords,
  institutionLabel,
  joinDate,
  newActivity,
  withKind,
  type Activity,
  type ActivityKind,
  type AskedDraft,
  type AskedPeriod,
  type RecordDraft,
  type RecordPeriod,
} from '@/lib/account-clarification';
import { COUNTRIES } from '@/lib/country-search';
import { Dropzone } from '../Dropzone';
import { Button, Card } from '../primitives';

const span = (p: { from: string; to: string }) =>
  `${dateWords(p.from)} to ${dateWords(p.to)}`;

function Field({
  label,
  id,
  children,
}: {
  label: string;
  id: string;
  children: ReactNode;
}) {
  return (
    <div className="acc-field">
      <label className="acc-label" htmlFor={id}>
        {label}
      </label>
      {children}
    </div>
  );
}

/** Year, and month and day when the client knows them. */
function PartialDate({
  id,
  label,
  value,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: string | null;
  disabled: boolean;
  onChange: (date: string) => void;
}) {
  const parts = dateParts(value);
  const set = (change: Partial<typeof parts>) =>
    onChange(joinDate({ ...parts, ...change }));
  return (
    <fieldset
      className="acc-field"
      style={{ border: 0, margin: 0, padding: 0 }}
    >
      <legend className="acc-label">
        {label}{' '}
        <span className="acc-label-opt">(month and day if you know them)</span>
      </legend>
      <div
        style={{ display: 'grid', gap: 8, gridTemplateColumns: '1fr 2fr 1fr' }}
      >
        <input
          id={id}
          aria-label={`${label}: year`}
          placeholder="Year"
          inputMode="numeric"
          maxLength={4}
          className="acc-input"
          disabled={disabled}
          value={parts.year}
          onChange={(e) => set({ year: e.target.value.replace(/\D/g, '') })}
        />
        <select
          aria-label={`${label}: month`}
          className="acc-input"
          disabled={disabled}
          value={parts.month}
          onChange={(e) =>
            set({
              month: e.target.value,
              ...(e.target.value ? {} : { day: '' }),
            })
          }
        >
          <option value="">Month</option>
          {MONTH_NAMES.map((name, i) => (
            <option key={name} value={String(i + 1).padStart(2, '0')}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label={`${label}: day`}
          className="acc-input"
          disabled={disabled || !parts.month}
          value={parts.day}
          onChange={(e) => set({ day: e.target.value })}
        >
          <option value="">Day</option>
          {Array.from({ length: 31 }, (_, i) =>
            String(i + 1).padStart(2, '0')
          ).map((d) => (
            <option key={d} value={d}>
              {Number(d)}
            </option>
          ))}
        </select>
      </div>
    </fieldset>
  );
}

const Reason = ({ children }: { children: string | null }) =>
  children ? (
    <div className="acc-task-box">
      <p className="acc-banner-title">What is still missing</p>
      <p>{children}</p>
    </div>
  ) : null;

const Received = () => (
  <p>
    <span className="acc-chip acc-chip-ok">Received</span> We have your answer
    for this period.
  </p>
);

/** One contribution period of the record: right, wrong or not sure. */
export function RecordPeriodCard({
  period: p,
  draft,
  busy,
  flags,
  onChange,
}: {
  period: RecordPeriod;
  draft: RecordDraft;
  busy: boolean;
  flags: ReactNode;
  onChange: (draft: RecordDraft) => void;
}) {
  const id = `period-${p.id}`;
  return (
    <div id={id} tabIndex={-1}>
      <Card title={span(p)} as="h3" size="sm">
        {p.label ? <p className="acc-card-muted">{p.label}</p> : null}
        <Reason>{p.returnReason}</Reason>
        {flags}
        {p.status !== 'open' ? (
          <Received />
        ) : (
          <>
            <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
              <legend>Were you working or insured in Germany then?</legend>
              {(
                [
                  ['confirmed', 'Yes, these dates are correct'],
                  ['corrected', 'The dates are different'],
                  ['unsure', "I'm not sure"],
                ] as const
              ).map(([value, text]) => (
                <label key={value} className="pay-confirm">
                  <input
                    type="radio"
                    name={id}
                    checked={draft.answer === value}
                    disabled={busy}
                    onChange={() => onChange({ ...draft, answer: value })}
                  />
                  <span>{text}</span>
                </label>
              ))}
            </fieldset>
            {draft.answer === 'corrected' ? (
              <>
                <PartialDate
                  id={`${id}-from`}
                  label="Correct start"
                  value={draft.correctedFrom}
                  disabled={busy}
                  onChange={(v) =>
                    onChange({ ...draft, correctedFrom: v || null })
                  }
                />
                <PartialDate
                  id={`${id}-to`}
                  label="Correct end"
                  value={draft.correctedTo}
                  disabled={busy}
                  onChange={(v) =>
                    onChange({ ...draft, correctedTo: v || null })
                  }
                />
              </>
            ) : null}
            {draft.answer && draft.answer !== 'confirmed' ? (
              <Field label="Anything we should know (optional)" id={`${id}-c`}>
                <textarea
                  id={`${id}-c`}
                  className="acc-input"
                  maxLength={1000}
                  disabled={busy}
                  value={draft.comment ?? ''}
                  onChange={(e) =>
                    onChange({ ...draft, comment: e.target.value || null })
                  }
                />
              </Field>
            ) : null}
          </>
        )}
      </Card>
    </div>
  );
}

function ActivityFields({
  activity: a,
  n,
  busy,
  onChange,
  onRemove,
}: {
  activity: Activity;
  n: number;
  busy: boolean;
  onChange: (a: Activity) => void;
  onRemove: () => void;
}) {
  const id = `activity-${a.id}`;
  const set = (change: Partial<Activity>) => onChange({ ...a, ...change });
  const place = institutionLabel(a.kind);
  return (
    <fieldset
      className="acc-form"
      style={{
        border: '1px solid var(--acc-stroke)',
        borderRadius: 12,
        margin: 0,
        padding: 16,
      }}
    >
      <legend className="acc-tl-title">Entry {n}</legend>
      <Field label="What did you do?" id={`${id}-kind`}>
        <select
          id={`${id}-kind`}
          className="acc-input"
          disabled={busy}
          value={a.kind}
          onChange={(e) =>
            onChange(withKind(a, e.target.value as ActivityKind))
          }
        >
          {Object.entries(ACTIVITIES).map(([kind, label]) => (
            <option key={kind} value={kind}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <PartialDate
        id={`${id}-from`}
        label="From"
        value={a.from}
        disabled={busy}
        onChange={(from) => set({ from })}
      />
      <PartialDate
        id={`${id}-to`}
        label="To"
        value={a.to}
        disabled={busy}
        onChange={(to) => set({ to: to || null })}
      />
      <label className="pay-confirm">
        <input
          type="checkbox"
          checked={a.approximate}
          disabled={busy}
          onChange={(e) => set({ approximate: e.target.checked })}
        />
        <span>These dates are approximate.</span>
      </label>
      <Field label="Country" id={`${id}-country`}>
        <select
          id={`${id}-country`}
          className="acc-input"
          disabled={busy}
          value={a.country}
          onChange={(e) => set({ country: e.target.value })}
        >
          <option value="">Choose a country</option>
          {COUNTRIES.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </select>
      </Field>
      {place ? (
        <>
          <Field label={place} id={`${id}-place`}>
            <input
              id={`${id}-place`}
              className="acc-input"
              maxLength={200}
              disabled={busy}
              value={a.institution ?? ''}
              onChange={(e) => set({ institution: e.target.value || null })}
            />
          </Field>
          <Field label="Its address, if you know it" id={`${id}-address`}>
            <input
              id={`${id}-address`}
              className="acc-input"
              maxLength={300}
              disabled={busy}
              value={a.address ?? ''}
              onChange={(e) => set({ address: e.target.value || null })}
            />
          </Field>
        </>
      ) : null}
      <Field label="Notes (optional)" id={`${id}-notes`}>
        <input
          id={`${id}-notes`}
          className="acc-input"
          maxLength={1000}
          disabled={busy}
          value={a.notes ?? ''}
          onChange={(e) => set({ notes: e.target.value || null })}
        />
      </Field>
      <div className="acc-actions">
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={onRemove}
        >
          Remove this entry
        </Button>
      </div>
    </fieldset>
  );
}

/** One period the office asks about: entries, own words, documents. */
export function AskedPeriodCard({
  period: p,
  draft,
  busy,
  flags,
  onChange,
  onSave,
  onUpload,
  onRemoveFile,
}: {
  period: AskedPeriod;
  draft: AskedDraft;
  busy: boolean;
  flags: ReactNode;
  onChange: (draft: AskedDraft) => void;
  onSave: (() => void) | null;
  onUpload: (file: File) => void;
  onRemoveFile: (id: string) => void;
}) {
  const id = `interval-${p.id}`;
  const open = p.status === 'open';
  const setActivity = (next: Activity) =>
    onChange({
      ...draft,
      activities: draft.activities.map((a) => (a.id === next.id ? next : a)),
    });
  return (
    <div id={id} tabIndex={-1}>
      <Card title={span(p)} as="h3" size="sm">
        {p.question ? <p>{p.question}</p> : null}
        <Reason>{p.returnReason}</Reason>
        {flags}
        {p.status !== 'open' && p.status !== 'evidence' ? (
          <Received />
        ) : (
          <>
            {open ? (
              <>
                <p>
                  What did you do in this period, in Germany or anywhere else?
                  Add one entry for each activity.
                </p>
                {draft.activities.map((a, i) => (
                  <ActivityFields
                    key={a.id}
                    activity={a}
                    n={i + 1}
                    busy={busy}
                    onChange={setActivity}
                    onRemove={() =>
                      onChange({
                        ...draft,
                        activities: draft.activities.filter(
                          (x) => x.id !== a.id
                        ),
                      })
                    }
                  />
                ))}
                <div className="acc-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy || draft.activities.length >= 20}
                    onClick={() =>
                      onChange({
                        ...draft,
                        activities: [
                          ...draft.activities,
                          newActivity(crypto.randomUUID(), p),
                        ],
                      })
                    }
                  >
                    Add an entry
                  </Button>
                </div>
                <Field
                  label="Explanation in your own words (optional)"
                  id={`${id}-explanation`}
                >
                  <textarea
                    id={`${id}-explanation`}
                    className="acc-input"
                    maxLength={2000}
                    disabled={busy}
                    value={draft.explanation ?? ''}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        explanation: e.target.value || null,
                      })
                    }
                  />
                </Field>
              </>
            ) : (
              <p>We have your answer. Only a document is still needed.</p>
            )}

            <p className="acc-tl-title">Supporting documents (optional)</p>
            {p.evidenceRequest ? (
              <div className="acc-task-box">
                <p>The pension office asks for: {p.evidenceRequest}</p>
              </div>
            ) : null}
            <p className="acc-card-muted">
              If available, please upload a degree certificate, enrolment
              confirmation or other relevant document. Providing supporting
              documents now may help us process your application faster.
            </p>
            {p.files.length ? (
              <ul>
                {p.files.map((f) => (
                  <li key={f.id}>
                    {f.fileName}{' '}
                    <button
                      type="button"
                      className="acc-link"
                      disabled={busy}
                      onClick={() => onRemoveFile(f.id)}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <Dropzone
              id={`${id}-file`}
              label="Upload document"
              files={[]}
              disabled={busy}
              onChange={(files) => files[0] && onUpload(files[0])}
            />
            {p.files.length ? null : (
              <label className="pay-confirm">
                <input
                  type="checkbox"
                  checked={draft.noEvidence}
                  disabled={busy}
                  onChange={(e) =>
                    onChange({ ...draft, noEvidence: e.target.checked })
                  }
                />
                <span>
                  I don&apos;t have any supporting documents for this period.
                </span>
              </label>
            )}
            {onSave ? (
              <div className="acc-actions">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy}
                  onClick={onSave}
                >
                  Save this period
                </Button>
              </div>
            ) : null}
          </>
        )}
      </Card>
    </div>
  );
}

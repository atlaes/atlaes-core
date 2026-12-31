'use client';

import {
  DATE_HELP,
  UNKNOWN,
  visibleQuestions,
  type Question,
  type Row,
  type Values,
} from '@/lib/account-child-raising';
import { Button } from './primitives';

interface Props {
  fields: Question[];
  values: Values | Row;
  /** Of the field with this path; '' for none. */
  messageOf: (path: string) => string;
  disabled: boolean;
  onChange: (values: Values) => void;
  path?: string;
  idPrefix: string;
}

/** The questions of one part, as the server describes them. */
export function QuestionFields({
  fields,
  values,
  messageOf,
  disabled,
  onChange,
  path = '',
  idPrefix,
}: Props) {
  const set = (key: string, value: string | Row[]) =>
    onChange({ ...values, [key]: value });
  return (
    <>
      {visibleQuestions(fields, values).map((f) => {
        const at = path + f.key;
        const id = `${idPrefix}-${at.replace(/\./g, '-')}`;
        const message = messageOf(at);
        const v = values[f.key];
        if (f.type === 'list')
          return (
            <ListField
              key={f.key}
              field={f}
              rows={Array.isArray(v) ? v : []}
              message={message}
              messageOf={messageOf}
              disabled={disabled}
              onChange={(rows) => set(f.key, rows)}
              path={at}
              idPrefix={idPrefix}
            />
          );
        return (
          <SingleField
            key={f.key}
            id={id}
            field={f}
            value={typeof v === 'string' ? v : ''}
            message={message}
            disabled={disabled}
            onChange={(value) => set(f.key, value)}
          />
        );
      })}
    </>
  );
}

const Optional = ({ field }: { field: Question }) =>
  field.optional ? <span className="acc-label-opt"> (optional)</span> : null;

function SingleField({
  id,
  field: f,
  value,
  message,
  disabled,
  onChange,
}: {
  id: string;
  field: Question;
  value: string;
  message: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const hint = [f.hint, f.type === 'date' ? DATE_HELP : '']
    .filter(Boolean)
    .join(' ');
  const about =
    [hint && `${id}-hint`, message && `${id}-error`]
      .filter(Boolean)
      .join(' ') || undefined;
  const notes = (
    <>
      {hint ? (
        <p id={`${id}-hint`} className="acc-label-opt">
          {hint}
        </p>
      ) : null}
      {message ? (
        <p id={`${id}-error`} className="acc-error">
          {message}
        </p>
      ) : null}
    </>
  );
  if (f.type === 'choice')
    return (
      <fieldset className="acc-field" aria-describedby={about}>
        <legend className="acc-label">
          {f.label}
          <Optional field={f} />
        </legend>
        {f.options?.map((o) => (
          <label key={o.value} className="pay-confirm">
            <input
              type="radio"
              name={id}
              checked={value === o.value}
              disabled={disabled}
              onChange={() => onChange(o.value)}
            />
            <span>{o.label}</span>
          </label>
        ))}
        {notes}
      </fieldset>
    );
  const unknown = value === UNKNOWN;
  const input = {
    id,
    className: 'acc-input',
    value: unknown ? '' : value,
    disabled: disabled || unknown,
    'aria-describedby': about,
    'aria-invalid': !!message,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      onChange(e.target.value),
  };
  return (
    <div className="acc-field">
      <label htmlFor={id} className="acc-label">
        {f.label}
        <Optional field={f} />
      </label>
      {f.type === 'long' ? (
        <textarea rows={3} maxLength={1500} {...input} />
      ) : (
        <input
          type="text"
          maxLength={f.type === 'date' ? 10 : 200}
          placeholder={f.type === 'date' ? 'DD.MM.YYYY' : undefined}
          {...input}
        />
      )}
      {f.mayBeUnknown ? (
        <label className="pay-confirm">
          <input
            type="checkbox"
            checked={unknown}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked ? UNKNOWN : '')}
          />
          <span>I don’t know</span>
        </label>
      ) : null}
      {notes}
    </div>
  );
}

function ListField({
  field: f,
  rows,
  message,
  messageOf,
  disabled,
  onChange,
  path,
  idPrefix,
}: {
  field: Question;
  rows: Row[];
  message: string;
  messageOf: (path: string) => string;
  disabled: boolean;
  onChange: (rows: Row[]) => void;
  path: string;
  idPrefix: string;
}) {
  // One empty entry to begin with; an empty one is not saved.
  const shown = rows.length ? rows : [{}];
  return (
    <fieldset className="acc-field">
      <legend className="acc-label">{f.label}</legend>
      {f.hint ? <p className="acc-label-opt">{f.hint}</p> : null}
      {shown.map((row, i) => (
        <div key={i} className="acc-card acc-card-tint">
          <div className="acc-form">
            <QuestionFields
              fields={f.fields ?? []}
              values={row}
              messageOf={messageOf}
              disabled={disabled}
              onChange={(next) =>
                onChange(shown.map((r, n) => (n === i ? (next as Row) : r)))
              }
              path={`${path}.${i}.`}
              idPrefix={idPrefix}
            />
            {rows.length > 1 ? (
              <div className="acc-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={disabled}
                  onClick={() => onChange(rows.filter((_, n) => n !== i))}
                >
                  Remove this entry
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      ))}
      {message ? <p className="acc-error">{message}</p> : null}
      <div className="acc-actions">
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          onClick={() => onChange([...shown, {}])}
        >
          {f.addLabel ?? 'Add another entry'}
        </Button>
      </div>
    </fieldset>
  );
}

'use client';

import { useState } from 'react';
import type {
  Clarification,
  ClarificationActivity,
  ClarificationInterval,
  ClarificationPeriod,
  FormAnswer,
} from '@/lib/clarifications-api';
import {
  ACTIVITY_LABELS,
  activityLine,
  attachedText,
  evidenceLine,
  hasPlace,
  isTranslated,
  periodAnswerLine,
  shownSpan,
} from '@/lib/clarification-rules';
import { Button, Field, StatusDot, inputClass } from '@/components/ui';

export type Change = (
  method: 'post' | 'put' | 'delete',
  path: string,
  body?: object | FormData
) => void;

interface Shared {
  c: Clarification;
  mayAsk: boolean;
  busy: boolean;
  change: Change;
  openFile: (documentId: string) => void;
}

const STATUS = {
  open: ['wait', 'Answer missing'],
  evidence: ['wait', 'Document asked for'],
  answered: ['info', 'To check'],
  accepted: ['good', 'Checked'],
} as const;

const optional = (v: string) => v.trim() || null;

/** How the client told us; it is kept with the answer. */
function Told({
  via,
  note,
  set,
}: {
  via: string;
  note: string;
  set: (v: { via: string; note: string }) => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      <Field label="Source">
        <select
          className={inputClass}
          value={via}
          onChange={(e) => set({ via: e.target.value, note })}
        >
          <option value="phone">Told on the phone</option>
          <option value="email">Told by e-mail</option>
          <option value="correction">Correction by us</option>
        </select>
      </Field>
      <div className="sm:col-span-2">
        <Field label="Note: who said it, and when">
          <input
            className={inputClass}
            value={note}
            onChange={(e) => set({ via, note: e.target.value })}
          />
        </Field>
      </div>
    </div>
  );
}
const NOT_TOLD = { via: 'phone', note: '' };

function ActivityRow({
  a,
  onChange,
  onRemove,
}: {
  a: ClarificationActivity;
  onChange: (a: ClarificationActivity) => void;
  onRemove: () => void;
}) {
  const input = (
    label: string,
    key: 'from' | 'to' | 'country' | 'institution' | 'address' | 'notes',
    placeholder = ''
  ) => (
    <Field label={label}>
      <input
        className={inputClass}
        placeholder={placeholder}
        value={a[key] ?? ''}
        onChange={(e) =>
          onChange({
            ...a,
            [key]:
              key === 'from'
                ? e.target.value
                : key === 'country'
                  ? e.target.value.toUpperCase().slice(0, 2)
                  : e.target.value || null,
          })
        }
      />
    </Field>
  );
  return (
    <div className="grid gap-2 rounded-md border border-gray-200 p-3 sm:grid-cols-4">
      <Field label="Activity">
        <select
          className={inputClass}
          value={a.kind}
          onChange={(e) =>
            onChange({
              ...a,
              kind: e.target.value,
              institution: hasPlace(e.target.value) ? a.institution : null,
            })
          }
        >
          {Object.entries(ACTIVITY_LABELS).map(([kind, label]) => (
            <option key={kind} value={kind}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      {input('From', 'from', '2015, 2015-03 or 2015-03-04')}
      {input('To', 'to', 'Empty: not known')}
      {input('Country', 'country', 'DE')}
      {hasPlace(a.kind) && input('Employer or school', 'institution')}
      {hasPlace(a.kind) && input('Address', 'address')}
      {input('Notes', 'notes')}
      <div className="flex items-end gap-3 text-sm">
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={a.approximate}
            onChange={(e) => onChange({ ...a, approximate: e.target.checked })}
          />
          Approximate
        </label>
        <Button size="sm" variant="danger" onClick={onRemove}>
          Remove
        </Button>
      </div>
    </div>
  );
}

function EnterInterval({
  i,
  busy,
  change,
  done,
}: {
  i: ClarificationInterval;
  busy: boolean;
  change: Change;
  done: () => void;
}) {
  const [activities, setActivities] = useState(i.activities);
  const [explanation, setExplanation] = useState(i.explanation ?? '');
  const [noEvidence, setNoEvidence] = useState(i.noEvidence);
  const [told, setTold] = useState(NOT_TOLD);
  const [file, setFile] = useState<File | null>(null);
  return (
    <div className="space-y-3 rounded-md bg-gray-50 p-3">
      {activities.map((a) => (
        <ActivityRow
          key={a.id}
          a={a}
          onChange={(next) =>
            setActivities(activities.map((x) => (x.id === a.id ? next : x)))
          }
          onRemove={() => setActivities(activities.filter((x) => x !== a))}
        />
      ))}
      <Button
        size="sm"
        onClick={() =>
          setActivities([
            ...activities,
            {
              id: crypto.randomUUID(),
              kind: 'employment',
              from: i.fromDate.slice(0, 4),
              to: null,
              approximate: false,
              country: '',
              institution: null,
              address: null,
              notes: null,
            },
          ])
        }
      >
        Add an activity
      </Button>
      <Field label="Explanation of the client">
        <textarea
          className={inputClass}
          rows={2}
          value={explanation}
          onChange={(e) => setExplanation(e.target.value)}
        />
      </Field>
      {!i.evidence.length && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={noEvidence}
            onChange={(e) => setNoEvidence(e.target.checked)}
          />
          The client said that there are no documents for this period
        </label>
      )}
      <Told {...told} set={setTold} />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={busy || !told.note.trim()}
          onClick={() => {
            change('put', `/intervals/${i.id}`, {
              version: i.version,
              activities,
              explanation: optional(explanation),
              noEvidence,
              ...told,
            });
            done();
          }}
        >
          Save the answer
        </Button>
        <input
          type="file"
          aria-label="Document from the client"
          accept="application/pdf,image/jpeg,image/png"
          className="text-xs"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        <Button
          size="sm"
          disabled={busy || !file || !told.note.trim()}
          onClick={() => {
            const form = new FormData();
            form.append('intervalId', i.id);
            form.append('via', told.via);
            form.append('note', told.note);
            form.append('file', file!);
            change('post', '/files', form);
            done();
          }}
        >
          Add the document
        </Button>
        <Button size="sm" variant="ghost" onClick={done}>
          Close
        </Button>
      </div>
    </div>
  );
}

function EnterPeriod({
  p,
  busy,
  change,
  done,
}: {
  p: ClarificationPeriod;
  busy: boolean;
  change: Change;
  done: () => void;
}) {
  const [answer, setAnswer] = useState(p.answer ?? 'confirmed');
  const [from, setFrom] = useState(p.correctedFrom ?? '');
  const [to, setTo] = useState(p.correctedTo ?? '');
  const [comment, setComment] = useState(p.comment ?? '');
  const [told, setTold] = useState(NOT_TOLD);
  return (
    <div className="space-y-3 rounded-md bg-gray-50 p-3">
      <div className="grid gap-2 sm:grid-cols-4">
        <Field label="Answer">
          <select
            className={inputClass}
            value={answer}
            onChange={(e) => setAnswer(e.target.value as typeof answer)}
          >
            <option value="confirmed">The dates are correct</option>
            <option value="corrected">Other dates</option>
            <option value="unsure">Not sure</option>
          </select>
        </Field>
        {answer === 'corrected' &&
          (
            [
              ['Correct start', from, setFrom],
              ['Correct end', to, setTo],
            ] as const
          ).map(([label, value, set]) => (
            <Field key={label} label={label}>
              <input
                className={inputClass}
                placeholder="2015, 2015-03 or 2015-03-04"
                value={value}
                onChange={(e) => set(e.target.value)}
              />
            </Field>
          ))}
        <Field label="Comment">
          <input
            className={inputClass}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
        </Field>
      </div>
      <Told {...told} set={setTold} />
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={busy || !told.note.trim()}
          onClick={() => {
            change('put', `/periods/${p.id}`, {
              version: p.version,
              answer,
              correctedFrom: answer === 'corrected' ? optional(from) : null,
              correctedTo: answer === 'corrected' ? optional(to) : null,
              comment: optional(comment),
              ...told,
            });
            done();
          }}
        >
          Save the answer
        </Button>
        <Button size="sm" variant="ghost" onClick={done}>
          Close
        </Button>
      </div>
    </div>
  );
}

/** German text of one period, and which documents go with it. */
function Review({
  item,
  busy,
  change,
  done,
}: {
  item: ClarificationPeriod | ClarificationInterval;
  busy: boolean;
  change: Change;
  done: () => void;
}) {
  const files = 'evidence' in item ? item.evidence : [];
  const [german, setGerman] = useState(item.germanText ?? item.draft);
  const [chosen, setChosen] = useState(
    files.filter((f) => f.selected).map((f) => f.id)
  );
  const attached = attachedText(
    files.filter((f) => chosen.includes(f.id) && !f.sent).map((f) => f.fileName)
  );
  return (
    <div className="space-y-3 rounded-md bg-gray-50 p-3">
      <Field
        label="German text for the pension office"
        hint="Words in brackets are still in English: put them into German and take the brackets out."
      >
        <textarea
          className={inputClass}
          lang="de"
          rows={6}
          value={german}
          onChange={(e) => setGerman(e.target.value)}
        />
      </Field>
      {files.map((f) => (
        <label key={f.id} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={chosen.includes(f.id)}
            onChange={(e) =>
              setChosen(
                e.target.checked
                  ? [...chosen, f.id]
                  : chosen.filter((id) => id !== f.id)
              )
            }
          />
          Send with it: {f.fileName}
        </label>
      ))}
      {attached && (
        <p className="whitespace-pre-line text-sm text-gray-600">
          Added under the text by itself:{'\n'}
          <span lang="de">{attached}</span>
        </p>
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={busy || !isTranslated(german)}
          onClick={() => {
            change('post', `/review/${item.id}`, {
              version: item.version,
              germanText: german,
              evidenceIds: chosen,
            });
            done();
          }}
        >
          Text checked
        </Button>
        <Button size="sm" variant="ghost" onClick={done}>
          Close
        </Button>
      </div>
    </div>
  );
}

/** One period: the letter, the answer and the reply together. */
export function ClarificationItem({
  item,
  c,
  mayAsk,
  busy,
  change,
  openFile,
}: Shared & { item: ClarificationPeriod | ClarificationInterval }) {
  const [open, setOpen] = useState<'enter' | 'review' | null>(null);
  const done = () => setOpen(null);
  const interval = 'evidence' in item ? item : null;
  const period = interval ? null : (item as ClarificationPeriod);
  const [tone, label] = STATUS[item.status];
  const flags = c.flags.filter(
    (f) => f.intervalId === item.id || f.periodId === item.id
  );
  return (
    <li className="space-y-2 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium">{shownSpan(item)}</span>
        <StatusDot tone={tone}>{label}</StatusDot>
        {item.page && (
          <span className="text-xs text-gray-500">Page {item.page}</span>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <p className="text-xs font-medium uppercase text-gray-500">
            Pension office
          </p>
          <p>
            {(interval ? interval.question : period?.label) ||
              (interval ? 'Asks about this period' : 'In the record')}
          </p>
          {interval?.evidenceRequest && (
            <p>Asks for a document: {interval.evidenceRequest}</p>
          )}
        </div>
        <div className="space-y-1">
          <p className="text-xs font-medium uppercase text-gray-500">Client</p>
          {period && <p>{periodAnswerLine(period)}</p>}
          {interval?.activities.map((a) => (
            <p key={a.id}>{activityLine(a)}</p>
          ))}
          {interval?.explanation && <p>“{interval.explanation}”</p>}
          {interval && (
            <p className="text-gray-500">{evidenceLine(interval)}</p>
          )}
          {interval?.evidence.map((e) => (
            <p key={e.id}>
              <button
                type="button"
                className="text-brand-dark underline"
                onClick={() => openFile(e.documentId)}
              >
                {e.fileName}
              </button>
              {e.sent && (
                <span className="text-xs text-gray-500"> · sent already</span>
              )}
            </p>
          ))}
        </div>
      </div>
      {flags.map((f) => (
        <p key={f.key} className="text-amber-800">
          {f.message}
          {f.confirmed && ' The client confirmed the answer.'}
        </p>
      ))}
      {item.returnReason && (
        <p className="text-gray-600">Asked again: {item.returnReason}</p>
      )}
      {item.status === 'accepted' && item.germanText && open !== 'review' && (
        <p lang="de" className="whitespace-pre-line text-gray-600">
          {item.germanText}
        </p>
      )}
      {open === 'enter' &&
        (interval ? (
          <EnterInterval i={interval} busy={busy} change={change} done={done} />
        ) : (
          <EnterPeriod p={period!} busy={busy} change={change} done={done} />
        ))}
      {open === 'review' && (
        <Review item={item} busy={busy} change={change} done={done} />
      )}
      {!open && c.state !== 'ended' && (
        <div className="flex flex-wrap gap-2">
          {c.state === 'response_received' && item.status !== 'open' && (
            <Button size="sm" onClick={() => setOpen('review')}>
              {item.status === 'accepted'
                ? 'Change the German text'
                : 'Check the German text'}
            </Button>
          )}
          {mayAsk && (
            <Button size="sm" variant="ghost" onClick={() => setOpen('enter')}>
              Enter what the client told us
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/** Questions of the form A0111 and its versions. */
export function ClarificationForm({
  c,
  mayAsk,
  busy,
  change,
  openFile,
}: Shared) {
  const [answers, setAnswers] = useState<
    Clarification['form']['answers'] | null
  >(null);
  const [told, setTold] = useState(NOT_TOLD);
  const shown = answers ?? c.form.answers;
  return (
    <div className="space-y-2 text-sm">
      <h3 className="font-medium">Form A0111</h3>
      {c.form.questions.map((q) => {
        const a = shown[q.key];
        return (
          <div key={q.key} className="grid gap-2 sm:grid-cols-3">
            <span className="sm:col-span-1">{q.text}</span>
            {answers ? (
              <>
                <select
                  aria-label={q.text}
                  className={inputClass}
                  value={a?.answer ?? ''}
                  onChange={(e) =>
                    setAnswers({
                      ...answers,
                      [q.key]: e.target.value
                        ? {
                            answer: e.target.value as FormAnswer,
                            details: a?.details ?? null,
                          }
                        : undefined,
                    })
                  }
                >
                  <option value="">No answer</option>
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                  <option value="unknown">Not known</option>
                </select>
                <input
                  aria-label={`${q.text} Details`}
                  className={inputClass}
                  value={a?.details ?? ''}
                  disabled={!a}
                  onChange={(e) =>
                    setAnswers({
                      ...answers,
                      [q.key]: { answer: a!.answer, details: e.target.value },
                    })
                  }
                />
              </>
            ) : (
              <span className="sm:col-span-2">
                {a
                  ? [
                      { yes: 'Yes', no: 'No', unknown: 'Not known' }[a.answer],
                      a.details,
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : 'No answer yet'}
              </span>
            )}
          </div>
        );
      })}
      {c.form.parentingToReview && (
        <p className="text-amber-800">
          The client raised a child: check if the office needs its own form for
          that time.
        </p>
      )}
      {answers ? (
        <div className="space-y-2">
          <Told {...told} set={setTold} />
          <Button
            size="sm"
            variant="primary"
            disabled={busy || !told.note.trim()}
            onClick={() => {
              change('put', '/questions', {
                version: c.form.version,
                answers,
                ...told,
              });
              setAnswers(null);
            }}
          >
            Save the answers
          </Button>
        </div>
      ) : (
        mayAsk &&
        c.state !== 'ended' && (
          <Button size="sm" onClick={() => setAnswers(c.form.answers)}>
            Enter what the client told us
          </Button>
        )
      )}
      <ul className="space-y-1">
        {c.form.versions.map((v) => (
          <li key={v.id}>
            Version {v.version}, form {v.edition}:{' '}
            {v.state === 'authorised'
              ? 'authorised by the client'
              : v.state === 'waiting'
                ? 'shown to the client, not authorised yet'
                : `replaced${v.supersededReason ? ` (${v.supersededReason})` : ''}`}{' '}
            {v.documentId && (
              <button
                type="button"
                className="text-brand-dark underline"
                onClick={() => openFile(v.documentId!)}
              >
                Open
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

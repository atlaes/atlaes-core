'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  acceptAnswers,
  childRaisingFile,
  correctAnswers,
  getChildRaising,
  linkCertificate,
  saveGerman,
  sendBack,
  startQuestionnaire,
  withdrawAcceptance,
  type Changed,
  type ChildRaisingView,
  type CorrectBody,
  type FormEntry,
  type FormVersion,
  type Question,
  type Questionnaire,
  type QuestionnaireForm,
  type Row,
  type SendBackBody,
  type StartBody,
  type Values,
} from '@/lib/child-raising-api';
import {
  UNKNOWN,
  changeLine,
  choicesOf,
  datesReadable,
  formStatus,
  formVersionLine,
  historyLine,
  mailOf,
  parentLine,
  questionnaireStatus,
  returnChoices,
  returnItem,
  questionLabel,
  visibleQuestions,
} from '@/lib/child-raising-rules';
import { copyText } from '@/components/portal/ui';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

type Run = (work: () => Promise<Changed>) => void;
interface Work {
  claimId: string;
  run: Run;
  busy: boolean;
}

/**
 * Claim page (GPR): the questions for the forms V0800 and V0805. The client
 * answers them in the account; staff check, correct and copy the German
 * answers here. Nothing is sent to the pension office from here: accepted
 * documents are recorded under "Forwarded to the pension office".
 *
 * ?childRaisingLetter=<letter id>#child-raising opens it for a letter.
 */
export function ChildRaisingCard({
  claimId,
  onChanged,
  wrap,
}: {
  claimId: string;
  onChanged: () => void;
  wrap: (body: React.ReactNode) => React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const queryKey = ['admin-claim', claimId, 'child-raising'];
  const query = useQuery({
    queryKey,
    queryFn: () => getChildRaising(claimId),
  });
  const letterId = useSearchParams().get('childRaisingLetter');
  const [form, setForm] = useState<
    'start' | 'correct' | 'return' | 'withdraw' | null
  >(letterId ? 'start' : null);
  const change = useMutation({
    mutationFn: (work: () => Promise<Changed>) => work(),
    onSuccess: ({ view }) => {
      setForm(null);
      queryClient.setQueryData(queryKey, view);
      for (const key of ['client-requests', 'document-dispatches'])
        void queryClient.invalidateQueries({ queryKey: [key, claimId] });
      onChanged();
    },
  });
  if (query.isLoading) return wrap(<Spinner />);
  const view = query.data;
  if (!view)
    return wrap(
      <ErrorText
        error={query.error}
        fallback="Could not load the questionnaire"
      />
    );
  const q = view.questionnaire;
  const work: Work = {
    claimId,
    run: (w) => change.mutate(w),
    busy: change.isPending,
  };
  const mayStart =
    !view.blocked && (!q || ['accepted', 'closed'].includes(q.state));
  // What was accepted stays as it is.
  const mayChange =
    !view.blocked && !!q && ['open', 'received'].includes(q.state);
  const toggle = (name: typeof form) => {
    change.reset();
    setForm(form === name ? null : name);
  };

  return wrap(
    <div className="space-y-4 text-sm text-gray-900">
      {view.blocked && <p className="text-gray-700">{view.blocked}</p>}
      {!q && !view.blocked && (
        <p className="text-gray-700">
          Not started. The client answers one list of questions in the account;
          the system finds out which V0805 are needed.
        </p>
      )}
      {q && <Overview q={q} view={view} work={work} />}

      {q?.canAccept && <Accept key={q.revision} q={q} work={work} />}
      <div className="flex flex-wrap gap-2">
        {q && mayChange && (
          <Button size="sm" onClick={() => toggle('correct')}>
            Correct an answer
          </Button>
        )}
        {q?.state === 'accepted' && !view.blocked && (
          <Button size="sm" onClick={() => toggle('withdraw')}>
            Take the acceptance back
          </Button>
        )}
        {q && !view.blocked && q.state !== 'open' && (
          <Button size="sm" onClick={() => toggle('return')}>
            Send back to the client
          </Button>
        )}
        {mayStart && (
          <Button
            size="sm"
            variant={q ? 'secondary' : 'primary'}
            onClick={() => toggle('start')}
          >
            {q ? 'Open it again for a new letter' : 'Ask the client'}
          </Button>
        )}
      </div>
      {form === 'start' && mayStart && (
        <StartForm work={work} letterId={letterId} again={!!q} />
      )}
      {form === 'correct' && q && mayChange && (
        <CorrectForm key={q.revision} q={q} work={work} />
      )}
      {form === 'withdraw' && q?.state === 'accepted' && (
        <WithdrawForm work={work} />
      )}
      {form === 'return' && q && q.state !== 'open' && (
        <ReturnForm q={q} work={work} />
      )}
      {change.isError && (
        <ErrorText error={change.error} fallback="That did not work" />
      )}
      {change.data?.emailed === false && (
        <p role="status" className="text-amber-900">
          The questions are in the client’s account. No e-mail was sent.{' '}
          {change.data.emailProblems?.join(' ')}
        </p>
      )}
      {q && <History q={q} work={work} />}
    </div>
  );
}

/** Words nobody gave in German are named; a tick lets them go out as is. */
function Accept({ q, work }: { q: Questionnaire; work: Work }) {
  const [asItIs, setAsItIs] = useState(false);
  const open = q.untranslated;
  return (
    <div className="space-y-2">
      {open.length > 0 && (
        <div className="space-y-2 rounded-md bg-amber-50 p-3 text-amber-900">
          <p className="font-medium">
            In the German text, but still in the client’s own words:
          </p>
          <ul className="list-disc pl-5">
            {open.map((u) => (
              <li key={u.text} className="break-words">
                {u.label}: “{u.text}”
              </li>
            ))}
          </ul>
          <p>
            Open “Check the answers” and choose “Write it in German”. If the
            words are German already, save them as they are.
          </p>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={asItIs}
              onChange={(e) => setAsItIs(e.target.checked)}
            />
            I have read these words. They can go to the pension office as they
            are.
          </label>
        </div>
      )}
      <Button
        size="sm"
        variant="primary"
        disabled={work.busy || (open.length > 0 && !asItIs)}
        onClick={() => work.run(() => acceptAnswers(work.claimId, asItIs))}
      >
        Accept the answers
      </Button>
    </div>
  );
}

function WithdrawForm({ work }: { work: Work }) {
  const [reason, setReason] = useState('');
  const ready = !!reason.trim() && !work.busy;
  return (
    <form
      className={formClass}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready)
          work.run(() => withdrawAcceptance(work.claimId, reason.trim()));
      }}
    >
      <p>
        The answers go back to our check. They can be corrected then, and cannot
        be forwarded until they are accepted again. The client gets no e-mail.
      </p>
      <Field label="Why?">
        <input
          maxLength={1000}
          className={inputClass}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <Button type="submit" size="sm" disabled={!ready}>
        {work.busy ? 'Saving…' : 'Take it back'}
      </Button>
    </form>
  );
}

function OpenFile({
  claimId,
  id,
  children,
}: {
  claimId: string;
  id: string;
  children: React.ReactNode;
}) {
  const open = useMutation({
    mutationFn: async () => {
      const url = await childRaisingFile(claimId, id);
      window.open(url, '_blank', 'noopener');
    },
  });
  return (
    <>
      <button
        type="button"
        className="underline disabled:opacity-50"
        disabled={open.isPending}
        onClick={() => open.mutate()}
      >
        {children}
      </button>
      {open.isError && (
        <ErrorText error={open.error} fallback="Could not open the file" />
      )}
    </>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'copied' | 'failed' | null>(null);
  return (
    <Button
      type="button"
      size="sm"
      onClick={async () => {
        setState((await copyText(text)) ? 'copied' : 'failed');
        setTimeout(() => setState(null), 2000);
      }}
    >
      {state === 'copied'
        ? 'Copied'
        : state === 'failed'
          ? 'Could not copy'
          : label}
    </Button>
  );
}

function Overview({
  q,
  view,
  work,
}: {
  q: Questionnaire;
  view: ChildRaisingView;
  work: Work;
}) {
  const status = questionnaireStatus(q);
  const mayChange = !view.blocked && ['open', 'received'].includes(q.state);
  return (
    <>
      <div>
        <StatusDot tone={status.tone} wrap>
          {status.text}
        </StatusDot>
        {q.state === 'open' && q.dueDate && (
          <p className="text-gray-600">Due {formatDate(q.dueDate)}</p>
        )}
        {q.children.map((c) => (
          <p key={c.key} className="text-gray-600">
            {c.name}: {c.done} of {c.total} parts done
          </p>
        ))}
      </div>
      {view.missingPdfs.length > 0 && (
        <p className="text-amber-900">
          The official PDF is not in the system yet:{' '}
          {view.missingPdfs
            .map((p) => `${p.form} (edition ${p.edition})`)
            .join(', ')}
          . The client confirms the answers without signing a form. Copy the
          German answers into the form or the portal.
        </p>
      )}
      {q.review.length > 0 && (
        <ul className="list-disc pl-5 text-amber-900">
          {q.review.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
      <ul className="divide-y divide-gray-100">
        {q.forms.map((f) => (
          <li key={f.key} className="space-y-2 py-3">
            <FormRow form={f} work={work} mayChange={mayChange} />
          </li>
        ))}
      </ul>
      {q.forms.length > 1 && (
        <CopyButton
          text={q.forms.map((f) => f.text).join('\n\n')}
          label="Copy all German answers"
        />
      )}
      {q.evidence.length > 0 && (
        <div>
          <p className="font-medium">Certificates</p>
          <ul className="space-y-2">
            {q.evidence.map((e) => (
              <Certificate key={e.key} e={e} q={q} view={view} work={work} />
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function FormRow({
  form: f,
  work,
  mayChange,
}: {
  form: QuestionnaireForm;
  work: Work;
  mayChange: boolean;
}) {
  const status = formStatus(f);
  const parent = parentLine(f);
  const missing = f.versions[0]?.notPlaced ?? [];
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <p className="font-medium">{f.title}</p>
        <StatusDot tone={status.tone} wrap>
          {status.text}
        </StatusDot>
      </div>
      {f.reasons.length > 0 && (
        <p className="text-gray-600">Needed: {f.reasons.join('; ')}</p>
      )}
      {parent && <p className="text-gray-600">{parent}</p>}
      {missing.length > 0 && (
        <p className="text-amber-900">
          Not on the PDF, add by hand: {missing.join(', ')}
        </p>
      )}
      <Versions versions={f.versions} claimId={work.claimId} />
      <div className="flex flex-wrap gap-2">
        <CopyButton text={f.text} label="Copy the German answers" />
      </div>
      <details>
        <summary className="cursor-pointer text-gray-700">
          Check the answers ({f.entries.length})
        </summary>
        <ul className="mt-2 divide-y divide-gray-100">
          {f.entries.map((e, i) => (
            <Entry
              key={e.key}
              e={e}
              heading={
                e.section !== f.entries[i - 1]?.section ? e.section : null
              }
              work={work}
              mayChange={mayChange}
            />
          ))}
        </ul>
      </details>
    </>
  );
}

const Versions = ({
  versions,
  claimId,
}: {
  versions: FormVersion[];
  claimId: string;
}) => (
  <ul className="space-y-0.5 text-xs text-gray-600">
    {versions.map((v) => (
      <li key={v.id} className="break-words">
        {formVersionLine(v, (iso) => formatDate(iso))}{' '}
        {v.hasFile && (
          <OpenFile claimId={claimId} id={v.id}>
            Open
          </OpenFile>
        )}
      </li>
    ))}
  </ul>
);

/** The client's answer beside the German one, each to copy on its own. */
function Entry({
  e,
  heading,
  work,
  mayChange,
}: {
  e: FormEntry;
  heading: string | null;
  work: Work;
  mayChange: boolean;
}) {
  const [german, setGerman] = useState<string | null>(null);
  return (
    <li className="space-y-1 py-2">
      {heading && <p className="font-medium">{heading}</p>}
      <p className="text-xs text-gray-600">
        {e.label}: {e.value}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 break-words">
          {e.de}: {e.noBox ? 'no box proposed, see the notes' : e.german}
        </p>
        <span className="flex gap-2">
          {e.own && mayChange && german === null && (
            <Button size="sm" onClick={() => setGerman(e.german)}>
              Write it in German
            </Button>
          )}
          {!e.noBox && <CopyButton text={e.german} label="Copy" />}
        </span>
      </div>
      {german !== null && (
        <form
          className="space-y-2"
          onSubmit={(ev) => {
            ev.preventDefault();
            work.run(() => saveGerman(work.claimId, e.raw, german));
            setGerman(null);
          }}
        >
          <Field
            label="In German"
            hint="Used wherever the client wrote exactly this. With an official PDF, a change needs a new signature."
          >
            <textarea
              rows={2}
              maxLength={1500}
              className={inputClass}
              value={german}
              onChange={(ev) => setGerman(ev.target.value)}
            />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={work.busy}>
              Save
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setGerman(null)}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}

function Certificate({
  e,
  q,
  view,
  work,
}: {
  e: Questionnaire['evidence'][number];
  q: Questionnaire;
  view: ChildRaisingView;
  work: Work;
}) {
  const [documentId, setDocument] = useState('');
  const child = q.children.find((c) => c.key === e.childKey)?.name;
  const mayLink = q.state !== 'accepted' && q.state !== 'closed';
  return (
    <li>
      {child}: {e.label}.{' '}
      {e.file ? (
        <OpenFile claimId={work.claimId} id={e.file.id}>
          {e.file.fileName}
        </OpenFile>
      ) : (
        <span className="text-amber-900">
          {e.note ? `Cannot be sent: ${e.note}` : 'Missing'}
        </span>
      )}
      {!e.file && mayLink && !view.blocked && view.files.length > 0 && (
        <span className="mt-1 flex flex-wrap gap-2">
          <select
            aria-label={`File on the claim for ${child}: ${e.label}`}
            className={`${inputClass} max-w-xs`}
            value={documentId}
            onChange={(ev) => setDocument(ev.target.value)}
          >
            <option value="">Already on file? Choose it</option>
            {view.files.map((f) => (
              <option key={f.documentId} value={f.documentId}>
                {f.fileName}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            disabled={!documentId || work.busy}
            onClick={() =>
              work.run(() =>
                linkCertificate(work.claimId, {
                  childKey: e.childKey,
                  kind: e.kind,
                  documentId,
                })
              )
            }
          >
            Use this file
          </Button>
        </span>
      )}
    </li>
  );
}

// ------------------------------------------------------------------- forms

const formClass = 'space-y-3 rounded-md bg-gray-50 p-3';

function MailFields({
  mail,
  onChange,
}: {
  mail: { subject: string; body: string };
  onChange: (mail: { subject: string; body: string }) => void;
}) {
  return (
    <>
      <Field label="E-mail subject (leave both empty to send none)">
        <input
          maxLength={200}
          className={inputClass}
          value={mail.subject}
          onChange={(e) => onChange({ ...mail, subject: e.target.value })}
        />
      </Field>
      <Field label="E-mail text">
        <textarea
          rows={5}
          maxLength={10000}
          className={inputClass}
          value={mail.body}
          onChange={(e) => onChange({ ...mail, body: e.target.value })}
        />
      </Field>
    </>
  );
}

function StartForm({
  work,
  letterId,
  again,
}: {
  work: Work;
  letterId: string | null;
  again: boolean;
}) {
  const [form, setForm] = useState({
    message: '',
    dueDate: '',
    officeDeadline: '',
  });
  const [mail, setMail] = useState({ subject: '', body: '' });
  const sent = mailOf(mail.subject, mail.body);
  const ready = !!form.message.trim() && sent !== undefined && !work.busy;
  return (
    <form
      className={formClass}
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        const body: StartBody = {
          message: form.message.trim(),
          dueDate: form.dueDate || null,
          officeDeadline: form.officeDeadline || null,
          letterId,
          mail: sent ?? null,
        };
        work.run(() => startQuestionnaire(work.claimId, body));
      }}
    >
      {letterId && <p>For the letter you came from.</p>}
      {again && (
        <p>
          The answers given before stay. The client changes what is new and
          confirms the forms that change.
        </p>
      )}
      <Field label="What does the pension office want? (the client reads this)">
        <textarea
          rows={3}
          maxLength={2000}
          className={inputClass}
          value={form.message}
          onChange={(e) => setForm({ ...form, message: e.target.value })}
        />
      </Field>
      <Field label="Date for the client (optional)">
        <input
          type="date"
          className={inputClass}
          value={form.dueDate}
          onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
        />
      </Field>
      <Field label="Deadline of the pension office (optional)">
        <input
          type="date"
          className={inputClass}
          value={form.officeDeadline}
          onChange={(e) => setForm({ ...form, officeDeadline: e.target.value })}
        />
      </Field>
      <MailFields mail={mail} onChange={setMail} />
      <Button type="submit" variant="primary" disabled={!ready}>
        {work.busy ? 'Saving…' : 'Put the questions in the account'}
      </Button>
    </form>
  );
}

function CorrectForm({ q, work }: { q: Questionnaire; work: Work }) {
  const [sectionId, setSection] = useState('');
  const [values, setValues] = useState<Values>({});
  const [channel, setChannel] = useState<CorrectBody['channel'] | ''>('');
  const [note, setNote] = useState('');
  const section = q.sections.find((s) => s.id === sectionId);
  const ready =
    !!section &&
    !!channel &&
    !!note.trim() &&
    datesReadable(section.fields, values) &&
    !work.busy;
  return (
    <form
      className={formClass}
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready || !section || !channel) return;
        work.run(() =>
          correctAnswers(work.claimId, {
            change: { section: section.id, values },
            revision: q.revision,
            channel,
            note: note.trim(),
          })
        );
      }}
    >
      <p>
        Only the forms that change have to be confirmed by the client again. The
        version they confirmed before is kept.
      </p>
      <Field label="Part">
        <select
          className={inputClass}
          value={sectionId}
          onChange={(e) => {
            setSection(e.target.value);
            setValues(
              q.sections.find((s) => s.id === e.target.value)?.values ?? {}
            );
          }}
        >
          <option value="">Choose a part</option>
          {q.sections.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
              {s.problems.length ? ' (not complete)' : ''}
            </option>
          ))}
        </select>
      </Field>
      {section && (
        <>
          <Questions
            fields={section.fields}
            values={values}
            onChange={setValues}
          />
          <Field label="Where does the correction come from?">
            <select
              className={inputClass}
              value={channel}
              onChange={(e) => setChannel(e.target.value as typeof channel)}
            >
              <option value="">Choose</option>
              <option value="phone">The client told us by phone</option>
              <option value="email">The client wrote an e-mail</option>
              <option value="review">We found it in our check</option>
            </select>
          </Field>
          <Field label="Note: who said what, and when">
            <input
              maxLength={1000}
              className={inputClass}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <Button type="submit" disabled={!ready}>
            {work.busy ? 'Saving…' : 'Save the correction'}
          </Button>
        </>
      )}
    </form>
  );
}

function Questions({
  fields,
  values,
  onChange,
}: {
  fields: Question[];
  values: Values | Row;
  onChange: (values: Values) => void;
}) {
  const set = (key: string, value: string | Row[]) =>
    onChange({ ...values, [key]: value });
  return (
    <>
      {visibleQuestions(fields, values).map((f) => {
        const v = values[f.key];
        if (f.type === 'list') {
          const rows = Array.isArray(v) ? v : [];
          return (
            <fieldset key={f.key} className="space-y-2">
              <legend className="text-xs font-medium uppercase tracking-wide text-gray-500">
                {questionLabel(f)}
              </legend>
              {rows.map((row, i) => (
                <div
                  key={i}
                  className="space-y-2 rounded-md border border-gray-200 p-2"
                >
                  <Questions
                    fields={f.fields ?? []}
                    values={row}
                    onChange={(next) =>
                      set(
                        f.key,
                        rows.map((r, n) => (n === i ? (next as Row) : r))
                      )
                    }
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      set(
                        f.key,
                        rows.filter((_, n) => n !== i)
                      )
                    }
                  >
                    Remove
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                size="sm"
                onClick={() => set(f.key, [...rows, {}])}
              >
                {f.addLabel ?? 'Add'}
              </Button>
            </fieldset>
          );
        }
        const value = typeof v === 'string' ? v : '';
        const hint = [
          f.hint,
          f.type === 'date' && 'YYYY-MM-DD, YYYY-MM or YYYY.',
          f.mayBeUnknown && `“${UNKNOWN}” for not known.`,
        ]
          .filter(Boolean)
          .join(' ');
        return (
          <Field key={f.key} label={questionLabel(f)} hint={hint || undefined}>
            {f.type === 'choice' ? (
              <select
                className={inputClass}
                value={value}
                onChange={(e) => set(f.key, e.target.value)}
              >
                <option value="">No answer</option>
                {choicesOf(f, value).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : f.type === 'long' ? (
              <textarea
                rows={2}
                maxLength={1500}
                className={inputClass}
                value={value}
                onChange={(e) => set(f.key, e.target.value)}
              />
            ) : (
              <input
                maxLength={200}
                className={inputClass}
                value={value}
                onChange={(e) => set(f.key, e.target.value)}
              />
            )}
          </Field>
        );
      })}
    </>
  );
}

function ReturnForm({ q, work }: { q: Questionnaire; work: Work }) {
  const [message, setMessage] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [items, setItems] = useState<{ value: string; message: string }[]>([]);
  const [mail, setMail] = useState({ subject: '', body: '' });
  const sent = mailOf(mail.subject, mail.body);
  const choices = returnChoices(q);
  const ready =
    !!message.trim() &&
    items.every((i) => i.value && i.message.trim()) &&
    sent !== undefined &&
    !work.busy;
  const set = (at: number, change: Partial<(typeof items)[number]>) =>
    setItems(items.map((x, n) => (n === at ? { ...x, ...change } : x)));
  return (
    <form
      className={formClass}
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        const body: SendBackBody = {
          message: message.trim(),
          items: items.map((i) => returnItem(i.value, i.message)),
          dueDate: dueDate || null,
          mail: sent ?? null,
        };
        work.run(() => sendBack(work.claimId, body));
      }}
    >
      <Field label="What should the client do? (the client reads this)">
        <textarea
          rows={3}
          maxLength={2000}
          className={inputClass}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </Field>
      {items.map((item, i) => (
        <div
          key={i}
          className="space-y-2 rounded-md border border-gray-200 p-2"
        >
          <Field label="Question or certificate">
            <select
              className={inputClass}
              value={item.value}
              onChange={(e) => set(i, { value: e.target.value })}
            >
              <option value="">Choose</option>
              {choices.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="What is needed there (the client reads this)">
            <input
              maxLength={1000}
              className={inputClass}
              value={item.message}
              onChange={(e) => set(i, { message: e.target.value })}
            />
          </Field>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setItems(items.filter((_, n) => n !== i))}
          >
            Remove
          </Button>
        </div>
      ))}
      <Button
        type="button"
        size="sm"
        onClick={() => setItems([...items, { value: '', message: '' }])}
      >
        Name a question or certificate
      </Button>
      <Field label="Date for the client (optional)">
        <input
          type="date"
          className={inputClass}
          value={dueDate}
          onChange={(e) => setDueDate(e.target.value)}
        />
      </Field>
      <MailFields mail={mail} onChange={setMail} />
      <Button type="submit" variant="primary" disabled={!ready}>
        {work.busy ? 'Saving…' : 'Send back'}
      </Button>
    </form>
  );
}

function History({ q, work }: { q: Questionnaire; work: Work }) {
  if (!q.history.length && !q.earlierForms.length && !q.earlierFiles.length)
    return null;
  return (
    <details>
      <summary className="cursor-pointer text-gray-700">History</summary>
      <ul className="mt-2 space-y-1 text-xs text-gray-600">
        {q.history.map((h) => (
          <li key={h.version}>
            {historyLine(h, (iso) => formatDate(iso, true))}
            {h.changes.length > 0 && (
              <ul className="list-disc pl-5">
                {h.changes.map((c, i) => (
                  <li key={i} className="break-words">
                    {changeLine(c)}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
        {q.earlierFiles.map((f) => (
          <li key={f.id}>
            Earlier certificate of {f.label}:{' '}
            <OpenFile claimId={work.claimId} id={f.id}>
              {f.fileName}
            </OpenFile>
            {f.reason ? ` (${f.reason})` : ''}
          </li>
        ))}
        {q.earlierForms.map((f) => (
          <li key={f.title}>
            No longer needed: {f.title}
            <Versions versions={f.versions} claimId={work.claimId} />
          </li>
        ))}
      </ul>
    </details>
  );
}

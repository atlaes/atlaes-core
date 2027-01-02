'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle } from 'lucide-react';
import { apiErrorMessage } from '@/lib/account-api';
import {
  cannotGetSignature,
  confirmForms,
  draftOf,
  getChildRaising,
  nextStep,
  noToTheRest,
  offersNo,
  prepareForms,
  readyToConfirm,
  removeCertificate,
  saveAnswers,
  stepsOf,
  toConfirm,
  toSave,
  uploadCertificate,
  type ChildRaising,
  type ChildRaisingEvidence,
  type ChildRaisingForm,
  type ChildRaisingSection,
  type Values,
} from '@/lib/account-child-raising';
import { AccountStateView } from '@/components/account/AccountStates';
import { Dropzone } from '@/components/account/Dropzone';
import { formatLongDate } from '@/components/account/format';
import { QuestionFields } from '@/components/account/QuestionFields';
import { RequestQuestions } from '@/components/account/RequestQuestions';
import {
  BackLink,
  Button,
  Card,
  Column,
  LinkButton,
  PageTitle,
} from '@/components/account/primitives';
import {
  accountKeys,
  useAccountView,
} from '@/components/account/useAccountView';
// The ticks look as on the payout pages.
import '@/components/account/payout/payout.css';

const TITLE = 'Questions about raising your children';
const FAILED = 'That did not go through. Please try again.';

/** Runs one change; the answer is the questionnaire as it is then. */
type Run = (
  work: () => Promise<ChildRaising>,
  then?: (q: ChildRaising) => void
) => void;

/** One list of questions for the forms V0800 and V0805. */
export default function ChildRaisingPage() {
  const params = useParams();
  const requestId = typeof params.id === 'string' ? params.id : '';
  const view = useAccountView('/account/child-raising/' + requestId);
  const queryClient = useQueryClient();
  const key = ['account-child-raising', requestId];
  const query = useQuery({
    queryKey: key,
    queryFn: () => getChildRaising(requestId),
    enabled: view.state === 'ready' && !!requestId,
    retry: false,
    // Coming back to the page must not replace what is being typed.
    refetchOnWindowFocus: false,
  });
  const [chosen, setChosen] = useState<string | null>(null);
  // Typed and not saved yet, in the part that is open.
  const [unsaved, setUnsaved] = useState(false);
  const work = useMutation({
    mutationFn: (run: () => Promise<ChildRaising>) => run(),
    onSuccess: (q) => {
      queryClient.setQueryData(key, q);
      if (q.state !== 'open')
        void queryClient.invalidateQueries({ queryKey: accountKeys.all });
    },
  });
  const run: Run = (change, then) => work.mutate(change, { onSuccess: then });

  if (view.state !== 'ready') return <AccountStateView view={view} />;
  const q = query.data;
  const task = view.data.openTasks.find((t) => t.id === requestId);
  const error = work.isError ? (
    <div role="alert">
      <p className="acc-error">{apiErrorMessage(work.error, FAILED)}</p>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          work.reset();
          void query.refetch();
        }}
      >
        Load the saved answers again
      </Button>
    </div>
  ) : null;

  if (!q || q.state !== 'open')
    return (
      <Column width={640}>
        <BackLink href="/account">← Back to your application</BackLink>
        <PageTitle>{TITLE}</PageTitle>
        {query.isLoading ? (
          <p role="status">Loading…</p>
        ) : q ? (
          <Sent
            q={q}
            openTasks={view.data.openTasks
              .filter((t) => !t.receivedAt)
              .map((t) => t.id)}
            run={run}
            busy={work.isPending}
          />
        ) : (
          <Card title="These questions are not available">
            <p className="acc-card-muted">
              {apiErrorMessage(
                query.error,
                'We could not load the questions. Please try again.'
              )}
            </p>
            <div className="acc-actions">
              <LinkButton href="/account">Back to your application</LinkButton>
            </div>
          </Card>
        )}
        {error}
      </Column>
    );

  const steps = stepsOf(q);
  const current = steps.find((s) => s.id === chosen)?.id ?? nextStep(q, null);
  const go = (id: string) => {
    work.reset();
    setUnsaved(false);
    setChosen(id);
  };
  const step = (id: string) => {
    const s = q.sections.find((x) => x.id === id);
    if (s)
      return (
        <SectionStep
          key={`${id}-${q.revision}`}
          q={q}
          section={s}
          run={run}
          busy={work.isPending}
          onTyped={() => setUnsaved(true)}
          onSaved={(now) => {
            // Something is missing: stay, and say what.
            const saved = now.sections.find((x) => x.id === id);
            if (saved?.problems.length) setUnsaved(false);
            else go(nextStep(now, id));
          }}
        />
      );
    const e = q.evidence.find((x) => `evidence:${x.key}` === id);
    if (e)
      return (
        <EvidenceStep
          key={id}
          q={q}
          evidence={e}
          run={run}
          busy={work.isPending}
          onNext={(now) => go(nextStep(now, id))}
        />
      );
    if (id === 'children')
      return (
        <ChildrenStep
          q={q}
          run={run}
          busy={work.isPending}
          onNext={() => go(nextStep(q, id))}
        />
      );
    return <ConfirmStep q={q} run={run} busy={work.isPending} />;
  };

  return (
    <Column width={640}>
      <BackLink href="/account">← Back to your application</BackLink>
      <PageTitle>{TITLE}</PageTitle>
      <div className="acc-task-box">
        {q.dueDate ? (
          <p className="acc-banner-title">Due by {formatLongDate(q.dueDate)}</p>
        ) : null}
        <p>{q.message}</p>
      </div>
      <Card>
        <p role="status">
          {q.done} of {q.total} parts done.
        </p>
        <p className="acc-card-muted">
          Each part is saved when you press “Save and continue”. You can stop at
          any time and go on later.
        </p>
        {q.children.length ? (
          <ul className="acc-card-muted">
            {q.children.map((c) => (
              <li key={c.key}>
                {c.name}: {c.done} of {c.total}
              </li>
            ))}
          </ul>
        ) : null}
      </Card>
      {steps.map((s) => (
        <section key={s.id} className="acc-card">
          <h2>
            <button
              type="button"
              className="acc-link"
              aria-expanded={s.id === current}
              disabled={work.isPending}
              onClick={() => {
                if (
                  s.id !== current &&
                  (!unsaved ||
                    window.confirm(
                      'Leave this part without saving what you typed?'
                    ))
                )
                  go(s.id);
              }}
            >
              {s.title}
            </button>{' '}
            {s.returned ? (
              <span className="acc-chip acc-chip-warn">Please check again</span>
            ) : s.done ? (
              <span className="acc-chip acc-chip-ok">Done</span>
            ) : null}
          </h2>
          {s.id === current ? (
            <>
              {step(s.id)}
              {error}
            </>
          ) : null}
        </section>
      ))}
      {task ? <RequestQuestions task={task} /> : null}
    </Column>
  );
}

function Notes({ notes }: { notes: string[] }) {
  return notes.length ? (
    <div className="acc-task-box">
      {notes.map((n) => (
        <p key={n}>{n}</p>
      ))}
    </div>
  ) : null;
}

function SectionStep({
  q,
  section: s,
  run,
  busy,
  onTyped,
  onSaved,
}: {
  q: ChildRaising;
  section: ChildRaisingSection;
  run: Run;
  busy: boolean;
  onTyped: () => void;
  onSaved: (q: ChildRaising) => void;
}) {
  const [draft, setDraft] = useState<Values>(() => draftOf(s));
  const [changed, setChanged] = useState(false);
  const [wrong, setWrong] = useState<string[]>([]);
  useEffect(() => {
    if (!changed) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed]);
  // Nothing is missing before the client answered here the first time.
  const begun = Object.keys(s.values).length > 0;
  const messageOf = (path: string) =>
    wrong.includes(path)
      ? 'We cannot read this date. Please write it as 03.05.2010, 05.2010 or 2010.'
      : (s.returned.find((r) => r.field === path)?.message ??
        (begun && !changed
          ? (s.problems.find((p) => p.field === path)?.message ?? '')
          : ''));
  const type = (values: Values) => {
    setDraft(values);
    setChanged(true);
    onTyped();
  };
  return (
    <form
      className="acc-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        const { values, wrong: unreadable } = toSave(s.fields, draft);
        setWrong(unreadable);
        if (unreadable.length) return;
        run(
          () => saveAnswers(q.requestId, { section: s.id, values }, q.revision),
          onSaved
        );
      }}
    >
      {s.intro ? <p className="acc-card-muted">{s.intro}</p> : null}
      <Notes notes={s.returned.filter((r) => !r.field).map((r) => r.message)} />
      {s.id === 'applicant' ? (
        <dl>
          {q.known.map((k) => (
            <div key={k.label}>
              <dt className="acc-label-opt">{k.label}</dt>
              <dd>{k.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {offersNo(s, draft) ? (
        <div>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => type(noToTheRest(s.fields, draft))}
          >
            Answer “No” to all open questions in this part
          </Button>
        </div>
      ) : null}
      <QuestionFields
        fields={s.fields}
        values={draft}
        messageOf={messageOf}
        disabled={busy}
        idPrefix={s.id.replace(/\W/g, '-')}
        onChange={type}
      />
      {begun && !changed && s.problems.length ? (
        <p role="status" className="acc-error">
          Saved. Some answers in this part are still missing or not right.
        </p>
      ) : null}
      <div className="acc-footer-row">
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Save and continue'}
        </Button>
      </div>
    </form>
  );
}

function ChildrenStep({
  q,
  run,
  busy,
  onNext,
}: {
  q: ChildRaising;
  run: Run;
  busy: boolean;
  onNext: () => void;
}) {
  const [removing, setRemoving] = useState<string | null>(null);
  const change = (what: { addChild: true } | { removeChild: string }) =>
    run(
      () => saveAnswers(q.requestId, what, q.revision),
      () => setRemoving(null)
    );
  return (
    <div className="acc-form">
      <p className="acc-card-muted">
        Add every child the pension office asks about: biological, adopted,
        step- and foster children. We ask about each child on their own.
      </p>
      <ul>
        {q.children.map((c) => (
          <li key={c.key} className="acc-actions">
            <span>{c.name}</span>
            {removing === c.key ? (
              <>
                <span>Remove this child with all answers about them?</span>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => change({ removeChild: c.key })}
                >
                  Yes, remove
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setRemoving(null)}
                >
                  No
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => setRemoving(c.key)}
              >
                Remove
              </Button>
            )}
          </li>
        ))}
      </ul>
      <div className="acc-actions">
        <Button
          variant={q.children.length ? 'secondary' : 'primary'}
          disabled={busy}
          onClick={() => change({ addChild: true })}
        >
          Add a child
        </Button>
        {q.children.length ? (
          <Button disabled={busy} onClick={onNext}>
            Continue
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function EvidenceStep({
  q,
  evidence: e,
  run,
  busy,
  onNext,
}: {
  q: ChildRaising;
  evidence: ChildRaisingEvidence;
  run: Run;
  busy: boolean;
  onNext: (q: ChildRaising) => void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [note, setNote] = useState(e.note ?? '');
  const id = `cannot-send-${e.key.replace(/\W/g, '-')}`;
  if (e.file) {
    const file = e.file;
    return (
      <div className="acc-form">
        <p>We have this document: {file.fileName}</p>
        <div className="acc-actions">
          <Button disabled={busy} onClick={() => onNext(q)}>
            Continue
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => run(() => removeCertificate(q.requestId, file.id))}
          >
            Use another file
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="acc-form">
      <Notes notes={e.returned.map((r) => r.message)} />
      <p className="acc-card-muted">
        Please upload a clear photo or scan, with all pages in one file.
      </p>
      <Dropzone
        id={`file-${id}`}
        files={files}
        onChange={setFiles}
        disabled={busy}
      />
      <div className="acc-footer-row">
        <Button
          disabled={busy || !files.length}
          onClick={() =>
            run(() => uploadCertificate(q.requestId, e, files[0]), onNext)
          }
        >
          {busy ? 'Saving…' : 'Upload and continue'}
        </Button>
      </div>
      <details open={!!e.note}>
        <summary className="acc-link">I cannot send this document</summary>
        <form
          className="acc-form"
          onSubmit={(ev) => {
            ev.preventDefault();
            run(
              () =>
                saveAnswers(q.requestId, { evidence: e.key, note }, q.revision),
              onNext
            );
          }}
        >
          <div className="acc-field">
            <label htmlFor={id} className="acc-label">
              Why not, and when could you send it?
            </label>
            <textarea
              id={id}
              rows={3}
              maxLength={1500}
              className="acc-input"
              value={note}
              disabled={busy}
              onChange={(ev) => setNote(ev.target.value)}
            />
          </div>
          <div className="acc-actions">
            <Button
              type="submit"
              variant="secondary"
              disabled={busy || !note.trim()}
            >
              Save and continue
            </Button>
          </div>
        </form>
      </details>
    </div>
  );
}

const Summary = ({ form }: { form: ChildRaisingForm }) => (
  <details>
    <summary className="acc-link">Read your answers in this form</summary>
    <dl>
      {form.summary.map((e, i) => (
        <div key={i}>
          <dt className="acc-label-opt">
            {e.section}: {e.label}
          </dt>
          <dd>{e.value}</dd>
        </div>
      ))}
    </dl>
  </details>
);

const OpenForm = ({ form }: { form: ChildRaisingForm }) =>
  form.url ? (
    <p>
      <a href={form.url} target="_blank" rel="noreferrer" className="acc-link">
        Open the German form
      </a>
    </p>
  ) : null;

function ConfirmStep({
  q,
  run,
  busy,
}: {
  q: ChildRaising;
  run: Run;
  busy: boolean;
}) {
  const [ticked, setTicked] = useState<string[]>([]);
  if (!q.complete)
    return (
      <p className="acc-card-muted">
        Please finish the other parts first. Then you can read everything once
        more here and confirm it.
      </p>
    );
  const waiting = toConfirm(q);
  if (waiting.some((f) => !f.id))
    return (
      <div className="acc-form">
        <p>
          All parts are done. Next, we put your answers together for you to read
          and confirm.
        </p>
        <div className="acc-footer-row">
          <Button
            disabled={busy}
            onClick={() => run(() => prepareForms(q.requestId))}
          >
            {busy ? 'One moment…' : 'Show my answers'}
          </Button>
        </div>
      </div>
    );
  const chosen = ticked.filter((id) => waiting.some((f) => f.id === id));
  const ready = readyToConfirm(q, chosen);
  return (
    <form
      className="acc-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !busy) run(() => confirmForms(q.requestId, chosen));
      }}
    >
      {q.forms.map((f) => (
        <div key={f.title} className="acc-form">
          <h3>{f.title}</h3>
          <Summary form={f} />
          <OpenForm form={f} />
          {f.confirmed ? (
            <p className="acc-card-muted">
              You confirmed this form before. It has not changed.
            </p>
          ) : q.signs && !f.url ? (
            <p role="alert" className="acc-error">
              This form cannot be opened. Please reload the page.
            </p>
          ) : (
            <label className="pay-confirm">
              <input
                type="checkbox"
                checked={chosen.includes(f.id!)}
                disabled={busy}
                onChange={(e) =>
                  setTicked(
                    e.target.checked
                      ? [...chosen, f.id!]
                      : chosen.filter((id) => id !== f.id)
                  )
                }
              />
              <span>{q.confirmationText}</span>
            </label>
          )}
        </div>
      ))}
      <p className="acc-card-muted">
        Our team checks everything before it goes to the pension office.
      </p>
      <div className="acc-footer-row">
        <Button type="submit" size="lg" disabled={!ready || busy}>
          {busy ? 'Sending…' : q.button}
        </Button>
      </div>
    </form>
  );
}

function Sent({
  q,
  openTasks,
  run,
  busy,
}: {
  q: ChildRaising;
  openTasks: string[];
  run: Run;
  busy: boolean;
}) {
  return (
    <>
      <Card>
        <div className="acc-success">
          <CheckCircle className="acc-success-icon" aria-hidden />
          <div className="acc-card-body">
            <p className="acc-tl-title">Thank you, we have your answers.</p>
            <p className="acc-card-muted">
              {q.state === 'received'
                ? 'We’re checking them and will let you know if we need anything else.'
                : 'There is nothing more for you to do here.'}
            </p>
          </div>
        </div>
      </Card>
      {q.forms.map((f) => (
        <Card key={f.title} title={f.title}>
          <Summary form={f} />
          <OpenForm form={f} />
          {f.id &&
          f.parentRequestId &&
          openTasks.includes(f.parentRequestId) ? (
            <ParentSignature
              q={q}
              formId={f.id}
              taskId={f.parentRequestId}
              run={run}
              busy={busy}
            />
          ) : null}
        </Card>
      ))}
      <div className="acc-actions">
        <LinkButton href="/account">Back to your application</LinkButton>
      </div>
    </>
  );
}

function ParentSignature({
  q,
  formId,
  taskId,
  run,
  busy,
}: {
  q: ChildRaising;
  formId: string;
  taskId: string;
  run: Run;
  busy: boolean;
}) {
  const [why, setWhy] = useState('');
  const queryClient = useQueryClient();
  const id = `no-signature-${formId}`;
  return (
    <div className="acc-form">
      <p>
        The other parent still has to sign this form by hand: download it, print
        it, have it signed and upload it.
      </p>
      <div className="acc-actions">
        <LinkButton href={'/account/tasks/' + encodeURIComponent(taskId)}>
          Upload the signed form, or ask for more time
        </LinkButton>
      </div>
      <details>
        <summary className="acc-link">I cannot obtain this signature</summary>
        <form
          className="acc-form"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => cannotGetSignature(q.requestId, formId, why.trim()),
              () =>
                void queryClient.invalidateQueries({
                  queryKey: accountKeys.all,
                })
            );
          }}
        >
          <div className="acc-field">
            <label htmlFor={id} className="acc-label">
              Please explain briefly
            </label>
            <textarea
              id={id}
              rows={3}
              maxLength={1000}
              className="acc-input"
              value={why}
              disabled={busy}
              onChange={(e) => setWhy(e.target.value)}
            />
          </div>
          <div className="acc-actions">
            <Button
              type="submit"
              variant="secondary"
              disabled={busy || !why.trim()}
            >
              {busy ? 'Sending…' : 'Go on without it'}
            </Button>
          </div>
        </form>
      </details>
    </div>
  );
}

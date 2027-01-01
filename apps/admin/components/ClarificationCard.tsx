'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  changeClarification,
  clarificationFileUrl,
  getClarification,
  proposeIntervals,
  type Clarification,
  type ClarificationView,
} from '@/lib/clarifications-api';
import {
  askAgainBody,
  CHECK_LABELS,
  DECISION_CHECK_LABELS,
  emptyLine,
  eventLine,
  pagesFrom,
  recordBody,
  shownSpan,
  stageOf,
  type CheckKey,
  type DecisionCheckKey,
  type RecordLine,
} from '@/lib/clarification-rules';
import {
  ClarificationForm,
  ClarificationItem,
  type Change,
} from '@/components/ClarificationItems';
import {
  Button,
  ErrorText,
  Field,
  Spinner,
  StatusDot,
  formatDate,
  inputClass,
} from '@/components/ui';

/**
 * Claim page (GPR): the pension office asks about the insurance record. The
 * refund claim itself goes on and nothing here changes it. The server
 * decides what is allowed (backend services/clarifications).
 */
export function ClarificationCard({
  claimId,
  onChanged,
  wrap,
}: {
  claimId: string;
  onChanged: () => void;
  wrap: (body: React.ReactNode) => React.ReactNode;
}) {
  const query = useQuery({
    queryKey: ['admin-claim', claimId, 'clarification'],
    queryFn: () => getClarification(claimId),
  });
  const work = useMutation({
    mutationFn: (v: Parameters<Change>) => changeClarification(claimId, ...v),
    onSuccess: () => {
      query.refetch();
      onChanged();
    },
    onError: () => void query.refetch(),
  });
  const file = useMutation({
    mutationFn: async (documentId: string) => {
      const url = await clarificationFileUrl(claimId, documentId);
      window.open(url, '_blank', 'noopener');
    },
  });
  const change: Change = (...v) => work.mutate(v);

  if (query.isLoading) return wrap(<Spinner />);
  if (!query.data)
    return wrap(
      <ErrorText
        error={query.error}
        fallback="Could not load the Kontenklärung"
      />
    );
  const {
    clarification: c,
    startable,
    mayAsk,
    decision,
    discrepancies,
  } = query.data;
  // Nothing to show on a claim without one.
  if (!c && !startable.length) return null;
  const busy = work.isPending;
  const shared = { mayAsk, busy, change, openFile: file.mutate };

  return wrap(
    <div className="space-y-4 text-sm">
      {discrepancies.map((d) => (
        <Discrepancy key={d.id} d={d} mayAsk={mayAsk} {...{ busy, change }} />
      ))}
      {(!c || c.state === 'ended') &&
        startable.map((s) => (
          <div key={s.actionId} className="flex flex-wrap items-center gap-3">
            <span>{s.title}</span>
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              onClick={() => change('post', '/start', { actionId: s.actionId })}
            >
              Start the Kontenklärung
            </Button>
          </div>
        ))}
      {c && (
        <>
          <Stage c={c} />
          {c.state === 'internal_review' ? (
            <>
              <Record
                key={[...c.periods, ...c.intervals].map((i) => i.id).join()}
                claimId={claimId}
                c={c}
                {...shared}
              />
              <Excerpt c={c} {...shared} />
            </>
          ) : (
            c.excerptDocumentId && (
              <Button
                size="sm"
                onClick={() => file.mutate(c.excerptDocumentId!)}
              >
                Open the page the client sees
              </Button>
            )
          )}
          {c.periods.length > 0 && (
            <div>
              <h3 className="font-medium">Contributions in the record</h3>
              <ul className="divide-y divide-gray-100">
                {c.periods.map((p) => (
                  <ClarificationItem key={p.id} item={p} c={c} {...shared} />
                ))}
              </ul>
            </div>
          )}
          {c.intervals.length > 0 && (
            <div>
              <h3 className="font-medium">Periods the office asks about</h3>
              <ul className="divide-y divide-gray-100">
                {c.intervals.map((i) => (
                  <ClarificationItem key={i.id} item={i} c={c} {...shared} />
                ))}
              </ul>
            </div>
          )}
          {c.form.used && <ClarificationForm c={c} {...shared} />}
          {(c.state === 'internal_review' || c.state === 'with_customer') &&
            mayAsk && <Ask key={c.state} c={c} busy={busy} change={change} />}
          {c.state === 'response_received' && (
            <>
              <Button
                variant="primary"
                disabled={
                  busy ||
                  [...c.periods, ...c.intervals].some(
                    (i) => i.status !== 'accepted'
                  )
                }
                onClick={() => change('post', '/approve')}
              >
                Approve the German reply
              </Button>
              {mayAsk && <AskAgain c={c} busy={busy} change={change} />}
            </>
          )}
          <Responses c={c} />
          {decision && mayAsk && (
            <Decision
              key={c.id}
              decision={decision}
              busy={busy}
              change={change}
            />
          )}
          {(c.state !== 'ended' || c.endedWithClaim) && (
            <End busy={busy} change={change} />
          )}
          <details>
            <summary className="cursor-pointer text-gray-600">History</summary>
            <ul className="mt-2 space-y-1">
              {c.events.map((e) => (
                <li key={e.id}>
                  {formatDate(e.at)}: {eventLine(e)}
                  {e.text && (
                    <span className="block whitespace-pre-line text-gray-500">
                      {e.text}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
      {work.data?.emailed === false && (
        <p className="text-amber-800">
          Saved. No e-mail was sent; the client sees it in the account.{' '}
          {work.data.emailProblems?.join(' ')}
        </p>
      )}
      <ErrorText error={work.error} fallback="Could not save" />
      <ErrorText error={file.error} fallback="Could not open the file" />
    </div>
  );
}

function Stage({ c }: { c: Clarification }) {
  const stage = stageOf(c);
  return (
    <div className="space-y-1">
      <StatusDot tone={stage.tone} wrap>
        {stage.label}
      </StatusDot>
      <p className="text-gray-600">{stage.next}</p>
      <p className="text-xs text-gray-500">
        {[
          c.letter && `Letter received ${formatDate(c.letter.receivedDate)}`,
          c.officeDeadline && `Office deadline ${formatDate(c.officeDeadline)}`,
          c.request?.dueDate && `Client until ${formatDate(c.request.dueDate)}`,
          c.request?.expectedDate &&
            `Client expects ${formatDate(c.request.expectedDate)}`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
    </div>
  );
}

type CardProps = { c: Clarification; busy: boolean; change: Change };

/** The periods as they stand in the letter, before the client is asked. */
function Record({ claimId, c, busy, change }: CardProps & { claimId: string }) {
  const [scope, setScope] = useState(c.scope);
  const [useA0111, setUseA0111] = useState(c.form.used);
  const [periods, setPeriods] = useState<RecordLine[]>(() =>
    c.periods.length
      ? c.periods.map((p) => ({
          id: p.id,
          from: p.fromDate,
          to: p.toDate,
          page: String(p.page ?? ''),
          text: p.label ?? '',
          evidenceRequest: '',
        }))
      : c.periodsRead.map((p) => ({
          ...emptyLine(),
          from: p.from,
          to: p.to,
          page: String(p.page),
          text: p.label,
        }))
  );
  const [intervals, setIntervals] = useState<RecordLine[]>(() =>
    c.intervals.map((i) => ({
      id: i.id,
      from: i.fromDate,
      to: i.toDate,
      page: String(i.page ?? ''),
      text: i.question ?? '',
      evidenceRequest: i.evidenceRequest ?? '',
    }))
  );
  const proposal = useMutation({
    mutationFn: () =>
      proposeIntervals(
        claimId,
        scope,
        periods
          .filter((p) => p.from && p.to)
          .map(({ from, to }) => ({ from, to }))
      ),
    onSuccess: (found) =>
      setIntervals([
        ...intervals,
        ...found
          .filter((f) => !intervals.some((i) => i.from === f.from))
          .map((f) => ({ ...emptyLine(), ...f })),
      ]),
  });
  const body = recordBody(scope, useA0111, periods, intervals);
  return (
    <div className="space-y-3">
      {!c.periods.length && c.periodsRead.length > 0 && (
        <p className="text-gray-600">
          These periods were read from the letter by the platform. Compare each
          one with the letter.
        </p>
      )}
      <div className="flex flex-wrap gap-4">
        <label className="flex items-center gap-2">
          The office asks for
          <select
            className={`${inputClass} !w-auto`}
            value={scope}
            onChange={(e) => setScope(e.target.value as typeof scope)}
          >
            <option value="gaps">single gaps</option>
            <option value="full_history">the whole history</option>
          </select>
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={useA0111}
            disabled={!c.form.available}
            onChange={(e) => setUseA0111(e.target.checked)}
          />
          Use the form A0111
        </label>
        {!c.form.available && (
          <span className="text-xs text-gray-500">
            The official form is not in the platform yet: send the German reply
            and fill the form in by hand.
          </span>
        )}
      </div>
      <Lines
        title="Contributions in the record"
        text="Label"
        lines={periods}
        set={setPeriods}
      />
      <Lines
        title="Periods the office asks about"
        text="Question of the office, in English"
        evidence
        lines={intervals}
        set={setIntervals}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={proposal.isPending}
          onClick={() => proposal.mutate()}
        >
          Suggest the gaps
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={busy || !body}
          onClick={() => change('put', '/record', body!)}
        >
          Save the periods
        </Button>
        {!body && (
          <span className="text-xs text-gray-500">
            Every line needs both days.
          </span>
        )}
      </div>
      <ErrorText error={proposal.error} fallback="Could not suggest the gaps" />
    </div>
  );
}

function Lines({
  title,
  text,
  evidence = false,
  lines,
  set,
}: {
  title: string;
  text: string;
  evidence?: boolean;
  lines: RecordLine[];
  set: (lines: RecordLine[]) => void;
}) {
  const field = (
    n: number,
    key: Exclude<keyof RecordLine, 'id'>,
    label: string,
    type = 'text'
  ) => (
    <input
      type={type}
      aria-label={`${title} ${n + 1}: ${label}`}
      placeholder={label}
      className={inputClass}
      value={lines[n][key]}
      onChange={(e) =>
        set(
          lines.map((l, i) => (i === n ? { ...l, [key]: e.target.value } : l))
        )
      }
    />
  );
  return (
    <fieldset className="space-y-2">
      <legend className="font-medium">{title}</legend>
      {lines.map((line, n) => (
        <div
          key={line.id ?? n}
          className="grid gap-2 sm:grid-cols-[9rem_9rem_5rem_1fr_auto]"
        >
          {field(n, 'from', 'From', 'date')}
          {field(n, 'to', 'To', 'date')}
          {field(n, 'page', 'Page', 'number')}
          <div className="space-y-2">
            {field(n, 'text', text)}
            {evidence &&
              field(n, 'evidenceRequest', 'Document the office asks for')}
          </div>
          <Button
            size="sm"
            variant="danger"
            onClick={() => set(lines.filter((_, i) => i !== n))}
          >
            Remove
          </Button>
        </div>
      ))}
      <Button size="sm" onClick={() => set([...lines, emptyLine()])}>
        Add a period
      </Button>
    </fieldset>
  );
}

/** Only the part of the record the client should see. */
function Excerpt({
  c,
  busy,
  change,
  openFile,
}: CardProps & { openFile: (id: string) => void }) {
  const [pages, setPages] = useState('');
  const numbers = pagesFrom(pages);
  const pdf = c.letter?.fileType === 'application/pdf';
  return (
    <div className="flex flex-wrap items-end gap-3">
      {pdf && (
        <>
          <Field label="Pages of the letter for the client">
            <input
              className={inputClass}
              placeholder="2, 4-6"
              value={pages}
              onChange={(e) => setPages(e.target.value)}
            />
          </Field>
          <Button
            size="sm"
            disabled={busy || !numbers}
            onClick={() => change('post', '/excerpt', { pages: numbers! })}
          >
            Use these pages
          </Button>
        </>
      )}
      <Field label={pdf ? 'or a file' : 'Page of the insurance record'}>
        <input
          type="file"
          className="text-xs"
          accept="application/pdf,image/jpeg,image/png"
          disabled={busy}
          onChange={(e) => {
            const chosen = e.target.files?.[0];
            if (!chosen) return;
            const form = new FormData();
            form.append('file', chosen);
            change('post', '/excerpt', form);
          }}
        />
      </Field>
      {c.excerptDocumentId && (
        <Button size="sm" onClick={() => openFile(c.excerptDocumentId!)}>
          Open what the client will see
        </Button>
      )}
    </div>
  );
}

function Mail({
  mail,
  set,
}: {
  mail: { subject: string; body: string } | null;
  set: (mail: { subject: string; body: string } | null) => void;
}) {
  return mail ? (
    <div className="space-y-2">
      <Field label="E-mail subject">
        <input
          className={inputClass}
          value={mail.subject}
          onChange={(e) => set({ ...mail, subject: e.target.value })}
        />
      </Field>
      <Field label="E-mail text (draft, please read it)">
        <textarea
          className={inputClass}
          rows={6}
          value={mail.body}
          onChange={(e) => set({ ...mail, body: e.target.value })}
        />
      </Field>
    </div>
  ) : null;
}

function DateField({
  label,
  value,
  set,
}: {
  label: string;
  value: string;
  set: (v: string) => void;
}) {
  return (
    <Field label={label}>
      <input
        type="date"
        className={inputClass}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </Field>
  );
}

/** Ask the client, or finish with what they told us directly. */
function Ask({ c, busy, change }: CardProps) {
  const first = c.state === 'internal_review';
  const [checked, setChecked] = useState<CheckKey[]>([]);
  const [dueDate, setDueDate] = useState('');
  const [deadline, setDeadline] = useState(c.officeDeadline ?? '');
  const [mail, setMail] = useState<Clarification['askDraft'] | null>(
    c.askDraft
  );
  const [note, setNote] = useState('');
  const all = Object.keys(CHECK_LABELS) as CheckKey[];
  const ready =
    !busy &&
    (!first || (checked.length === all.length && !!c.intervals.length));
  const common = {
    checked,
    dueDate: dueDate || null,
    officeDeadline: deadline || null,
  };
  return (
    <div className="space-y-3 rounded-md border border-gray-200 p-3">
      {first && (
        <>
          {all.map((k) => (
            <label key={k} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={checked.includes(k)}
                onChange={(e) =>
                  setChecked(
                    e.target.checked
                      ? [...checked, k]
                      : checked.filter((x) => x !== k)
                  )
                }
              />
              {CHECK_LABELS[k]}
            </label>
          ))}
          <div className="grid gap-2 sm:grid-cols-2">
            <DateField
              label="Office deadline"
              value={deadline}
              set={setDeadline}
            />
            <DateField
              label="Date for the client"
              value={dueDate}
              set={setDueDate}
            />
          </div>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={!!mail}
              onChange={(e) => setMail(e.target.checked ? c.askDraft : null)}
            />
            Also send an e-mail
          </label>
          <Mail mail={mail} set={setMail} />
          <Button
            variant="primary"
            disabled={!ready || !c.excerptDocumentId}
            onClick={() => change('post', '/send', { ...common, mail })}
          >
            Ask the client
          </Button>
          {!c.excerptDocumentId && (
            <p className="text-xs text-gray-500">
              Save the periods and choose the page of the record first.
            </p>
          )}
        </>
      )}
      <details>
        <summary className="cursor-pointer text-gray-600">
          The client told us everything on the phone or by e-mail
        </summary>
        <div className="mt-2 space-y-2">
          <p className="text-gray-600">
            Enter the answers under each period first. This needs no signature.
          </p>
          <Field label="Note: who said it, and when">
            <input
              className={inputClass}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <Button
            size="sm"
            disabled={!ready || !note.trim()}
            onClick={() =>
              change('post', '/answered', {
                note,
                ...(first ? common : {}),
              })
            }
          >
            The answers are complete
          </Button>
        </div>
      </details>
    </div>
  );
}

/** Back to the client, only for the periods chosen here. */
function AskAgain({ c, busy, change }: CardProps) {
  const [open, setOpen] = useState(false);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [only, setOnly] = useState<Record<string, boolean>>({});
  const [questions, setQuestions] = useState('');
  const [sign, setSign] = useState(c.form.used && !c.form.signedVersion);
  const [dueDate, setDueDate] = useState('');
  const [deadline, setDeadline] = useState(c.officeDeadline ?? '');
  const [mail, setMail] = useState<Clarification['askDraft'] | null>(
    c.askDraft
  );
  if (!open)
    return (
      <Button className="ml-2" onClick={() => setOpen(true)}>
        Ask the client again
      </Button>
    );
  const body = askAgainBody(c, {
    reasons,
    only,
    questions,
    sign,
    dueDate,
    officeDeadline: deadline,
    mail,
  });
  return (
    <div className="space-y-3 rounded-md border border-gray-200 p-3">
      <p className="text-gray-600">
        Write what is missing only where the client should look again. The
        client reads it; the other answers stay as they are.
      </p>
      {[...c.periods, ...c.intervals].map((i) => (
        <div key={i.id} className="space-y-1">
          <Field label={shownSpan(i)}>
            <input
              className={inputClass}
              placeholder="What is missing"
              value={reasons[i.id] ?? ''}
              onChange={(e) =>
                setReasons({ ...reasons, [i.id]: e.target.value })
              }
            />
          </Field>
          {'evidence' in i && (
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={!!only[i.id]}
                onChange={(e) => setOnly({ ...only, [i.id]: e.target.checked })}
              />
              Only a document; the answer stays
            </label>
          )}
        </div>
      ))}
      {c.form.used && (
        <>
          <Field label="Questions of the form A0111">
            <input
              className={inputClass}
              placeholder="What is missing"
              value={questions}
              onChange={(e) => setQuestions(e.target.value)}
            />
          </Field>
          {!c.form.signedVersion && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={sign}
                onChange={(e) => setSign(e.target.checked)}
              />
              Read and sign the completed form
            </label>
          )}
        </>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        <DateField label="Office deadline" value={deadline} set={setDeadline} />
        <DateField
          label="Date for the client"
          value={dueDate}
          set={setDueDate}
        />
      </div>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={!!mail}
          onChange={(e) => setMail(e.target.checked ? c.askDraft : null)}
        />
        Also send an e-mail
      </label>
      <Mail mail={mail} set={setMail} />
      <div className="flex gap-2">
        <Button
          variant="primary"
          disabled={
            busy || !(body.items.length || body.questionsReason || sign)
          }
          onClick={() => change('post', '/return', body)}
        >
          Ask again
        </Button>
        <Button variant="ghost" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
    </div>
  );
}

/** The approved replies; submitting them stays a step by hand. */
function Responses({ c }: { c: Clarification }) {
  const [copied, setCopied] = useState<string | null>(null);
  if (!c.responses.length) return null;
  return (
    <div className="space-y-3">
      <h3 className="font-medium">German reply</h3>
      {c.responses.map((r) => (
        <div key={r.id} className="space-y-2 rounded-md bg-gray-50 p-3">
          <p className="text-gray-600">
            Version {r.version}, approved {formatDate(r.approvedAt)}
            {r.approvedBy && ` by ${r.approvedBy}`} ·{' '}
            {r.forwardedOn
              ? `forwarded ${formatDate(r.forwardedOn)}`
              : r.ready
                ? 'ready to submit'
                : 'replaced'}
          </p>
          <p lang="de" className="whitespace-pre-line">
            {r.germanText}
          </p>
          <Button
            size="sm"
            onClick={async () => {
              await navigator.clipboard.writeText(r.germanText);
              setCopied(r.id);
            }}
          >
            {copied === r.id ? 'Copied' : 'Copy the text'}
          </Button>
        </div>
      ))}
    </div>
  );
}

/** The office decided: only the Kontenklärung ends, the refund goes on. */
function Decision({
  decision,
  busy,
  change,
}: Omit<CardProps, 'c'> & {
  decision: NonNullable<ClarificationView['decision']>;
}) {
  const [open, setOpen] = useState(false);
  const [letterId, setLetterId] = useState('');
  const [checked, setChecked] = useState<DecisionCheckKey[]>([]);
  const [note, setNote] = useState('');
  const [mail, setMail] = useState<Clarification['askDraft'] | null>(
    decision.draft
  );
  const all = Object.keys(DECISION_CHECK_LABELS) as DecisionCheckKey[];
  if (!open)
    return (
      <div>
        <Button size="sm" onClick={() => setOpen(true)}>
          The Feststellungsbescheid is here
        </Button>
      </div>
    );
  return (
    <div className="space-y-3 rounded-md border border-gray-200 p-3">
      <p className="text-gray-600">
        This ends the Kontenklärung only. The refund claim, its deadlines and
        its other tasks stay as they are. The letter goes into the account of{' '}
        {decision.email ?? 'the client'}.
      </p>
      {decision.letters.length ? (
        <Field label="Letter">
          <select
            className={inputClass}
            value={letterId}
            onChange={(e) => {
              setLetterId(e.target.value);
              // Checked was the other letter.
              setChecked([]);
            }}
          >
            <option value="">Choose the letter</option>
            {decision.letters.map((l) => (
              <option key={l.id} value={l.id}>
                {formatDate(l.receivedDate)}: {l.fileName}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <p>
          No other letter is filed on this claim yet. File the decision in the
          letter queue first.
        </p>
      )}
      {letterId && (
        <>
          <a
            href={`/letters/${letterId}`}
            target="_blank"
            rel="noreferrer"
            className="text-brand-dark underline"
          >
            Open the letter
          </a>
          {all.map((k) => (
            <label key={k} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={checked.includes(k)}
                onChange={(e) =>
                  setChecked(
                    e.target.checked
                      ? [...checked, k]
                      : checked.filter((x) => x !== k)
                  )
                }
              />
              {DECISION_CHECK_LABELS[k]}
            </label>
          ))}
          <Field label="Internal note (an estimate, a period left out, a difference)">
            <textarea
              className={inputClass}
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={!!mail}
              onChange={(e) =>
                setMail(e.target.checked ? decision.draft : null)
              }
            />
            Also send an e-mail
          </label>
          <Mail mail={mail} set={setMail} />
        </>
      )}
      <div className="flex gap-2">
        <Button
          variant="primary"
          disabled={
            busy ||
            !letterId ||
            !decision.email ||
            checked.length !== all.length
          }
          onClick={() =>
            change('post', '/decision', {
              letterId,
              email: decision.email,
              checked,
              note: note.trim() || null,
              mail,
            })
          }
        >
          Clarification complete
        </Button>
        <Button variant="ghost" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
    </div>
  );
}

function Discrepancy({
  d,
  mayAsk,
  busy,
  change,
}: Omit<CardProps, 'c'> & {
  d: ClarificationView['discrepancies'][number];
  mayAsk: boolean;
}) {
  const [note, setNote] = useState('');
  return (
    <div className="space-y-2 rounded-md bg-amber-50 p-3">
      <p className="font-medium">
        The client says that the decision is not right ({formatDate(d.at)})
      </p>
      <p className="whitespace-pre-line">{d.text}</p>
      {mayAsk && (
        <div className="flex flex-wrap items-end gap-2">
          <Field label="What you did">
            <input
              className={inputClass}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <Button
            size="sm"
            disabled={busy || !note.trim()}
            onClick={() => change('post', `/discrepancies/${d.id}`, { note })}
          >
            Settled
          </Button>
        </div>
      )}
    </div>
  );
}

function End({ busy, change }: Omit<CardProps, 'c'>) {
  const [reason, setReason] = useState<string | null>(null);
  if (reason === null)
    return (
      <div>
        <Button size="sm" variant="danger" onClick={() => setReason('')}>
          End without an answer
        </Button>
      </div>
    );
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Field label="Why it ends">
        <input
          className={inputClass}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <Button
        size="sm"
        variant="danger"
        disabled={busy || !reason.trim()}
        onClick={() => change('post', '/cancel', { reason })}
      >
        End the Kontenklärung
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setReason(null)}>
        Close
      </Button>
    </div>
  );
}

'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  downloadRefilingFile,
  getRefilings,
  saveEnclosures,
  sendRefilingStep,
  type RefilingView,
} from '@/lib/refilings-api';
import {
  CHANGE_LABELS,
  CHANNEL_LABELS,
  filingTitle,
  refilingStep,
  reviewReady,
  showRefilingCard,
  takeBackReady,
  type RefilingChange,
} from '@/lib/refiling-rules';
import type { TaskPerson } from '@/lib/staff-tasks-api';
import {
  Button,
  ErrorText,
  Field,
  formatDate,
  inputClass,
} from '@/components/ui';

type Refiling = NonNullable<RefilingView['refiling']>;
type Send = (work: () => Promise<unknown>) => void;

const todayBerlin = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
const nameOf = (p: TaskPerson | null) =>
  p ? (p.name ?? p.email) : 'Former staff member';

/**
 * Claim page (GPR): the applications of the claim, and the second one after
 * a rejection. Shows nothing on a claim with one application and no plan.
 */
export function RefilingCard({
  claimId,
  onChanged,
  wrap,
}: {
  claimId: string;
  onChanged: () => void;
  wrap: (body: React.ReactNode) => React.ReactNode;
}) {
  const queryClient = useQueryClient();
  // The prefix is refreshed with the rejection of the claim.
  const query = useQuery({
    queryKey: ['admin-rejections', 'refiling', claimId],
    queryFn: () => getRefilings(claimId),
  });
  const save = useMutation({
    mutationFn: (work: () => Promise<unknown>) => work(),
    onSettled: () => {
      void queryClient.invalidateQueries({
        predicate: ({ queryKey: [key] }) =>
          typeof key === 'string' &&
          /^(admin-(claim|letter|rejection|client)|staff-)/.test(key),
      });
      onChanged();
    },
  });
  if (query.isLoading) return null;
  const view = query.data;
  if (!view)
    return wrap(
      <ErrorText error={query.error} fallback="Could not load applications" />
    );
  if (!showRefilingCard(view)) return null;
  const r = view.refiling;
  const step = r && refilingStep(r);
  const parts = {
    view,
    busy: save.isPending,
    send: save.mutate as Send,
  };
  return wrap(
    <div className="space-y-4 text-sm text-gray-700">
      <ul className="space-y-2">
        {view.filings.map((f) => (
          <li key={f.number}>
            <p className="font-medium text-gray-900">
              {filingTitle(f, view.filings)}: {formatDate(f.filedOn)}
            </p>
            {(f.reference || f.evidenceNote) && (
              <p className="text-xs text-gray-500">
                {[f.reference, f.evidenceNote].filter(Boolean).join(' · ')}
              </p>
            )}
          </li>
        ))}
      </ul>
      {view.filings.length > 1 && view.allowed.decide && (
        <CorrectDate key={view.filings.length} {...parts} />
      )}
      {view.updatesHeld && <HeldUpdates {...parts} held={view.updatesHeld} />}
      {r && step === 'prepare' && !view.releaseEnabled && (
        <div className="space-y-2 border-t border-gray-100 pt-4">
          <p>
            Another application is being prepared. What was entered is kept.
          </p>
          <Problems r={r} />
        </div>
      )}
      {r && step === 'prepare' && view.releaseEnabled && (
        <div className="space-y-4 border-t border-gray-100 pt-4">
          <p>
            Waiting period ends: {formatDate(r.waitingPeriodEnd)} · Follow-up:{' '}
            {formatDate(r.followUpOn)}
          </p>
          <Contact key={`c${r.version}`} {...parts} r={r} />
          <Review key={`v${r.version}`} {...parts} r={r} />
          <Enclosures key={`e${r.version}`} {...parts} r={r} />
          <Release {...parts} r={r} />
        </div>
      )}
      {r && step === 'with_firm' && (
        <WithFirm key={r.version} {...parts} r={r} />
      )}
      {save.isError && (
        <ErrorText error={save.error} fallback="Could not save" />
      )}
    </div>
  );
}

interface Parts {
  view: RefilingView;
  busy: boolean;
  send: Send;
}
type StepParts = Parts & { r: Refiling };

const Heading = ({ children }: { children: React.ReactNode }) => (
  <h3 className="font-semibold text-gray-900">{children}</h3>
);

function Contact({ view, r, busy, send }: StepParts) {
  const [open, setOpen] = useState(false);
  const [on, setOn] = useState(todayBerlin());
  const [channel, setChannel] = useState('');
  const [answers, setAnswers] = useState('');
  const [changes, setChanges] = useState<RefilingChange | ''>('');
  const [declaration, setDeclaration] = useState('');
  const c = r.contact;
  return (
    <div className="space-y-2">
      <Heading>1. Client contacted, circumstances asked</Heading>
      {c && (
        <div>
          <p>
            {formatDate(c.on)} · {CHANNEL_LABELS[c.channel] ?? c.channel} ·{' '}
            {CHANGE_LABELS[c.changes]} · {nameOf(c.by)}
          </p>
          <p className="whitespace-pre-line text-gray-500">{c.answers}</p>
          {c.declarationRequested && (
            <p className="text-amber-700">
              The DRV asked for a declaration on renewed compulsory insurance.
            </p>
          )}
        </div>
      )}
      {view.allowed.contact && !open && (
        <Button size="sm" onClick={() => setOpen(true)}>
          {c ? 'Record a new contact' : 'Record the contact'}
        </Button>
      )}
      {open && (
        <form
          className="space-y-3 rounded-md bg-gray-50 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            send(() =>
              sendRefilingStep(view.claimId, 'contact', {
                version: r.version,
                contactedOn: on,
                channel,
                answers: answers.trim(),
                changes,
                declarationRequested: declaration === 'yes',
              })
            );
          }}
        >
          <Field label="Contacted on" htmlFor="refiling-on">
            <input
              id="refiling-on"
              type="date"
              required
              max={todayBerlin()}
              className={inputClass}
              value={on}
              onChange={(e) => setOn(e.target.value)}
            />
          </Field>
          <Field label="How" htmlFor="refiling-channel">
            <select
              id="refiling-channel"
              required
              className={inputClass}
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
            >
              <option value="">Choose…</option>
              {Object.entries(CHANNEL_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="What the client answered" htmlFor="refiling-answers">
            <textarea
              id="refiling-answers"
              required
              rows={3}
              className={inputClass}
              value={answers}
              onChange={(e) => setAnswers(e.target.value)}
            />
          </Field>
          <Field label="Changes since the rejection" htmlFor="refiling-changes">
            <select
              id="refiling-changes"
              required
              className={inputClass}
              value={changes}
              onChange={(e) => setChanges(e.target.value as RefilingChange)}
            >
              <option value="">Choose…</option>
              {Object.entries(CHANGE_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Did the DRV ask for a declaration on renewed insurance?"
            htmlFor="refiling-declaration"
          >
            <select
              id="refiling-declaration"
              required
              className={inputClass}
              value={declaration}
              onChange={(e) => setDeclaration(e.target.value)}
            >
              <option value="">Choose…</option>
              <option value="no">No</option>
              <option value="yes">Yes</option>
            </select>
          </Field>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={busy}>
              Save
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function Review({ view, r, busy, send }: StepParts) {
  const [note, setNote] = useState('');
  return (
    <div className="space-y-2">
      <Heading>2. Checked by a manager</Heading>
      {r.review ? (
        <p>
          {formatDate(r.review.at)} · {nameOf(r.review.by)}
          {r.review.note && ` · ${r.review.note}`}
        </p>
      ) : !r.contact ? (
        <p className="text-gray-500">After the contact with the client.</p>
      ) : !view.allowed.decide ? (
        <p className="text-gray-500">Waiting for a manager.</p>
      ) : (
        <>
          <Field
            label={
              r.contact.changes === 'none'
                ? 'Note (optional)'
                : 'Why the application can still go out'
            }
            htmlFor="refiling-review"
          >
            <textarea
              id="refiling-review"
              rows={2}
              className={inputClass}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <Button
            size="sm"
            disabled={busy || !reviewReady(r.contact.changes, note)}
            onClick={() =>
              send(() =>
                sendRefilingStep(view.claimId, 'review', {
                  version: r.version,
                  note: note.trim() || null,
                })
              )
            }
          >
            The application can go out again
          </Button>
        </>
      )}
    </div>
  );
}

function Enclosures({ view, r, busy, send }: StepParts) {
  const [ids, setIds] = useState(r.documentIds);
  const [full, setFull] = useState(!!r.fullPackReason);
  const [reason, setReason] = useState(r.fullPackReason ?? '');
  const locked = !view.allowed.prepare;
  return (
    <div className="space-y-2">
      <Heading>3. Enclosures of the letter</Heading>
      {view.enclosures.map((d) => (
        <label key={d.id} className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-1"
            disabled={locked || (!!d.problem && !ids.includes(d.id))}
            checked={ids.includes(d.id)}
            onChange={(e) =>
              setIds((x) =>
                e.target.checked
                  ? [...x, d.id]
                  : x.filter((other) => other !== d.id)
              )
            }
          />
          <span>
            {d.name}
            <span className="block text-xs text-gray-500">
              {d.role.replace(/_/g, ' ')} · {formatDate(d.addedOn)}
              {d.problem && ` · ${d.problem}`}
            </span>
          </span>
        </label>
      ))}
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-1"
          disabled={locked}
          checked={full}
          onChange={(e) => setFull(e.target.checked)}
        />
        <span>
          Enclose a complete new application (only when really needed)
        </span>
      </label>
      {full && (
        <Field label="Why it is needed" htmlFor="refiling-full">
          <input
            id="refiling-full"
            disabled={locked}
            className={inputClass}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      )}
      {!locked && (
        <Button
          size="sm"
          disabled={busy || (full && !reason.trim())}
          onClick={() =>
            send(() =>
              saveEnclosures(view.claimId, {
                version: r.version,
                documentIds: ids,
                fullPackReason: full ? reason.trim() : null,
              })
            )
          }
        >
          Save enclosures
        </Button>
      )}
    </div>
  );
}

function Preview({ view }: { view: RefilingView }) {
  const file = useMutation({
    mutationFn: () => downloadRefilingFile(view.claimId),
  });
  return (
    <>
      <Button size="sm" disabled={file.isPending} onClick={() => file.mutate()}>
        {file.isPending ? 'Loading…' : 'Download the file'}
      </Button>
      {file.isError && (
        <ErrorText error={file.error} fallback="Could not load the file" />
      )}
    </>
  );
}

function Problems({ r }: Pick<StepParts, 'r'>) {
  if (!r.problems.length) return null;
  return (
    <ul className="list-disc space-y-1 pl-5 text-amber-800">
      {r.problems.map((p) => (
        <li key={p}>{p}</li>
      ))}
    </ul>
  );
}

function Release({ view, r, busy, send }: StepParts) {
  return (
    <div className="space-y-2">
      <Heading>4. Release to the law firm</Heading>
      <Problems r={r} />
      <p className="text-xs text-gray-500">
        The firm finds the file in its portal; no e-mail is sent. The processing
        time starts again only when the posting date is recorded.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {view.allowed.prepare && <Preview view={view} />}
        {view.allowed.release && (
          <Button
            size="sm"
            variant="primary"
            disabled={busy || r.problems.length > 0}
            onClick={() =>
              send(() =>
                sendRefilingStep(view.claimId, 'release', {
                  version: r.version,
                })
              )
            }
          >
            Release the second application
          </Button>
        )}
      </div>
    </div>
  );
}

function WithFirm({ view, r, busy, send }: StepParts) {
  const [filedOn, setFiledOn] = useState('');
  const [evidence, setEvidence] = useState('');
  const [reason, setReason] = useState('');
  const [notPosted, setNotPosted] = useState(false);
  return (
    <div className="space-y-4 border-t border-gray-100 pt-4">
      <p>
        The second application is with the law firm since{' '}
        {formatDate(r.released?.at)}.{' '}
        {r.downloadedAt
          ? `Downloaded on ${formatDate(r.downloadedAt)}.`
          : 'Not downloaded yet.'}
      </p>
      {r.problems.length > 0 && (
        <>
          <p className="font-medium text-amber-800">
            Stopped: the law firm cannot download it and is told not to send it.
            Settle this first, or take the file back. If it was posted all the
            same, record that: staff get an urgent task, and the client updates
            wait for a manager.
          </p>
          <Problems r={r} />
        </>
      )}
      {r.contents && (
        <p className="text-gray-500">Enclosures: {r.contents.join(', ')}</p>
      )}
      {view.allowed.prepare && <Preview view={view} />}
      {view.allowed.decide && (
        <>
          <div className="space-y-2 rounded-md bg-gray-50 p-3">
            <Heading>Posted, and the firm did not enter it</Heading>
            <Field label="Posted on" htmlFor="refiling-posted">
              <input
                id="refiling-posted"
                type="date"
                max={todayBerlin()}
                className={inputClass}
                value={filedOn}
                onChange={(e) => setFiledOn(e.target.value)}
              />
            </Field>
            <Field label="What proves it" htmlFor="refiling-evidence">
              <input
                id="refiling-evidence"
                className={inputClass}
                value={evidence}
                onChange={(e) => setEvidence(e.target.value)}
              />
            </Field>
            <Button
              size="sm"
              disabled={busy || !filedOn || !evidence.trim()}
              onClick={() =>
                send(() =>
                  sendRefilingStep(view.claimId, 'posted', {
                    version: r.version,
                    filedOn,
                    evidenceNote: evidence.trim(),
                  })
                )
              }
            >
              Record the posting
            </Button>
          </div>
          <div className="space-y-2 rounded-md bg-gray-50 p-3">
            <Heading>Take the file back</Heading>
            <Field label="Why" htmlFor="refiling-back">
              <input
                id="refiling-back"
                className={inputClass}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
            {r.downloadedAt && (
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={notPosted}
                  onChange={(e) => setNotPosted(e.target.checked)}
                />
                <span>I asked the law firm: it was not posted</span>
              </label>
            )}
            <Button
              size="sm"
              variant="danger"
              disabled={
                busy ||
                !takeBackReady(
                  { reason, firmDidNotPost: notPosted },
                  r.downloadedAt
                )
              }
              onClick={() =>
                send(() =>
                  sendRefilingStep(view.claimId, 'take-back', {
                    version: r.version,
                    reason: reason.trim(),
                    firmDidNotPost: notPosted,
                  })
                )
              }
            >
              Take back
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function HeldUpdates({
  view,
  busy,
  send,
  held,
}: Parts & { held: NonNullable<RefilingView['updatesHeld']> }) {
  const [reason, setReason] = useState('');
  return (
    <div className="space-y-2 rounded-md bg-amber-50 p-3">
      <p className="font-medium text-amber-800">
        The client updates are on hold since the last application.
      </p>
      {held.waitsFor ? (
        <p className="text-amber-800">{held.waitsFor}</p>
      ) : view.allowed.decide ? (
        <>
          {held.closes.map((r, i) => (
            <p key={i} className="text-amber-800">
              This also closes the rejection of {formatDate(r.decisionDate)},
              recorded for the application of {formatDate(r.filedOn)}. If it is
              about the last application, correct the filing date in the
              rejection instead.
            </p>
          ))}
          <Field label="Why they can go on" htmlFor="refiling-resume">
            <input
              id="refiling-resume"
              className={inputClass}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <Button
            size="sm"
            disabled={busy || !reason.trim()}
            onClick={() =>
              send(() =>
                sendRefilingStep(view.claimId, 'resume-updates', {
                  reason: reason.trim(),
                })
              )
            }
          >
            Let the client updates go on
          </Button>
        </>
      ) : (
        <p className="text-gray-500">Waiting for a manager.</p>
      )}
    </div>
  );
}

function CorrectDate({ view, busy, send }: Parts) {
  const [open, setOpen] = useState(false);
  const [filedOn, setFiledOn] = useState('');
  const [reason, setReason] = useState('');
  if (!open)
    return (
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        Correct the last date
      </Button>
    );
  return (
    <div className="space-y-2 rounded-md bg-gray-50 p-3">
      <Field label="Really posted on" htmlFor="refiling-correct">
        <input
          id="refiling-correct"
          type="date"
          max={todayBerlin()}
          className={inputClass}
          value={filedOn}
          onChange={(e) => setFiledOn(e.target.value)}
        />
      </Field>
      <Field label="Why" htmlFor="refiling-correct-why">
        <input
          id="refiling-correct-why"
          className={inputClass}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={busy || !filedOn || !reason.trim()}
          onClick={() =>
            send(() =>
              sendRefilingStep(view.claimId, 'filing-date', {
                filedOn,
                reason: reason.trim(),
              })
            )
          }
        >
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
